import { describe, expect, test } from "bun:test";
import { taskOption } from "../src/editing";
import {
  byRecency,
  cloneCandidates,
  deleteTask,
  editTask,
  elapsedMs,
  finishTask,
  isPaused,
  isRunning,
  mergeRecords,
  overlappingTasks,
  parseLog,
  pausedTasks,
  pauseRunning,
  recentProjects,
  resumeTask,
  runningTasks,
  sessionProblem,
  startTask,
  withStatus,
  type Session,
  type Task,
} from "../src/tasks";

/** A time on the test day, e.g. at("09:30"). */
const at = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00.000Z`);
const MIN = 60_000;

/** sessions: ["09:00-10:00", "11:00-"], where a missing end means running. */
function task(id: string, sessions: string[], extra: Partial<Task> = {}): Task {
  const parsed = sessions.map((s) => {
    const [start, end] = s.split("-");
    return { start: at(start!).toISOString(), end: end ? at(end).toISOString() : null };
  });
  const last = parsed.at(-1);
  return {
    id,
    name: `Task ${id}`,
    project: "Website",
    status: "in_progress",
    sessions: parsed,
    updatedAt: last?.end ?? last?.start ?? at("00:00").toISOString(),
    deleted: false,
    ...extra,
  };
}

const HOURLY = { type: "hourly", cents: 8500 } as const;

/** Appends changes to a log and merges it, as the store does. */
const apply = (tasks: Task[], changes: Task[]) => mergeRecords([...tasks, ...changes]);
const line = (t: Task) => JSON.stringify(t) + "\n";

describe("parseLog", () => {
  const a = task("a", ["09:00-10:00"]);
  const b = task("b", ["10:00-"]);

  test("reads every record, including CRLF and blank lines", () => {
    expect(parseLog(line(a) + line(b))).toEqual({ records: [a, b], badLines: [] });
    expect(parseLog(JSON.stringify(a) + "\r\n\r\n" + line(b))).toEqual({ records: [a, b], badLines: [] });
    expect(parseLog("")).toEqual({ records: [], badLines: [] });
  });

  test("ignores an incomplete last line wherever it was cut", () => {
    const full = JSON.stringify(b);
    for (let cut = 1; cut < full.length; cut++) {
      expect(parseLog(line(a) + full.slice(0, cut))).toEqual({ records: [a], badLines: [] });
    }
  });

  test("keeps a complete last line that only lacks its newline", () => {
    expect(parseLog(line(a) + JSON.stringify(b)).records).toEqual([a, b]);
  });

  test("skips and reports complete lines that aren't valid tasks", () => {
    const bad = [
      "{oops",
      "null",
      "42",
      JSON.stringify({ ...a, updatedAt: "yesterday" }),
      JSON.stringify({ ...a, status: "paused" }),
      JSON.stringify({ ...a, sessions: [{ start: "x", end: null }] }),
      JSON.stringify({ ...a, sessions: [null] }),
    ];
    const r = parseLog(line(a) + bad.join("\n") + "\n" + line(b));
    expect(r.records).toEqual([a, b]);
    expect(r.badLines).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });
});

describe("mergeRecords", () => {
  const old = task("a", ["09:00-"], { updatedAt: "2026-12-10T09:00:00Z" });
  const newer = task("a", ["09:00-10:00"], { updatedAt: "2026-12-10T10:00:00Z" });

  test("the newest updatedAt wins in any order", () => {
    expect(mergeRecords([old, newer])).toEqual([newer]);
    expect(mergeRecords([newer, old])).toEqual([newer]);
  });

  test("compares times, not strings ('…00Z' is older than '…00.500Z')", () => {
    const later = { ...old, name: "later", updatedAt: "2026-12-10T09:00:00.500Z" };
    expect(mergeRecords([later, old])).toEqual([later]);
  });

  test("the later record wins a tie", () => {
    const tie = { ...old, name: "tie" };
    expect(mergeRecords([old, tie])).toEqual([tie]);
  });

  test("a deleted task disappears, even when an older copy is read afterwards", () => {
    const deleted = { ...newer, deleted: true, updatedAt: "2026-12-10T11:00:00Z" };
    const other = task("b", ["10:00-"]);
    expect(mergeRecords([deleted, old, newer, other])).toEqual([other]);
  });

  test("a deletion loses to a newer edit", () => {
    expect(mergeRecords([{ ...old, deleted: true }, newer])).toEqual([newer]);
  });
});

describe("elapsedMs", () => {
  test("adds up multiple sessions and counts a running one up to now", () => {
    const t = task("a", ["09:00-10:30", "11:00-11:15", "13:00-"]);
    expect(elapsedMs(t, at("13:20"))).toBe((90 + 15 + 20) * MIN);
  });

  test("a session that starts in the future counts as zero, not negative", () => {
    expect(elapsedMs(task("a", ["09:00-10:00", "12:00-"]), at("11:00"))).toBe(60 * MIN);
  });
});

describe("lists", () => {
  test("recency follows the last session, with a running task first", () => {
    const tasks = [task("old", ["08:00-09:00"]), task("run", ["07:00-07:10", "09:30-"]), task("new", ["07:30-11:00"])];
    expect(byRecency(tasks).map((t) => t.id)).toEqual(["run", "new", "old"]);
  });

  test("clone candidates: 5 at most, no repeats, and not the running task", () => {
    const tasks = [
      task("running", ["12:00-"]),
      task("same as running", ["11:30-11:40"], { name: "Task running" }),
      task("1", ["11:00-11:10"]),
      task("1 again", ["10:50-10:55"], { name: "Task 1" }),
      task("1 other project", ["10:40-10:45"], { name: "Task 1", project: "Admin" }),
      ...["2", "3", "4", "5"].map((id, i) => task(id, [`0${9 - i}:00-0${9 - i}:10`], { status: "done" })),
    ];
    expect(cloneCandidates(tasks).map((t) => t.id)).toEqual(["1", "1 other project", "2", "3", "4"]);
  });

  test("projects, most recently used first", () => {
    const tasks = [
      task("a", ["08:00-09:00"], { project: "Admin" }),
      task("b", ["09:00-10:00"]),
      task("c", ["07:00-07:30"], { project: "Admin" }),
    ];
    expect(recentProjects(tasks)).toEqual(["Website", "Admin"]);
  });
});

describe("one-timer rule", () => {
  test("starting a task pauses the running one at the same moment", () => {
    const before = [task("a", ["09:00-"])];
    const changes = startTask(before, { name: "B", project: "Admin" }, at("10:00"));
    expect(changes).toHaveLength(2);
    expect(changes[0]).toEqual(task("a", ["09:00-10:00"]));
    expect(changes[1]).toMatchObject({
      name: "B",
      project: "Admin",
      status: "in_progress",
      sessions: [{ start: at("10:00").toISOString(), end: null }],
    });
    expect(runningTasks(apply(before, changes)).map((t) => t.name)).toEqual(["B"]);
  });

  test("resuming a task pauses the running one", () => {
    const before = [task("a", ["08:00-09:00"]), task("b", ["09:00-"])];
    const after = apply(before, resumeTask(before, "a", at("10:00")));
    expect(after.find((t) => t.id === "a")!.sessions).toEqual(task("a", ["08:00-09:00", "10:00-"]).sessions);
    expect(runningTasks(after).map((t) => t.id)).toEqual(["a"]);
    expect(pausedTasks(after).map((t) => t.id)).toEqual(["b"]);
  });

  test("two timers left running on two computers are both paused", () => {
    const before = [task("a", ["08:00-"]), task("b", ["09:00-"])];
    expect(runningTasks(before).map((t) => t.id)).toEqual(["b", "a"]);
    const after = apply(before, startTask(before, { name: "C", project: "Admin" }, at("10:00")));
    expect(runningTasks(after).map((t) => t.name)).toEqual(["C"]);
  });
});

describe("actions", () => {
  test("cloning makes a new task and leaves the original alone", () => {
    const original = task("a", ["08:00-09:00"], { status: "done" });
    const changes = startTask([original], original, at("10:00"));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ name: original.name, project: original.project, status: "in_progress" });
    expect(changes[0]!.id).not.toBe(original.id);
    expect(changes[0]!.sessions).toHaveLength(1);
  });

  test("pausing keeps the task in progress; with nothing running it changes nothing", () => {
    const [paused] = pauseRunning([task("a", ["09:00-"])], at("10:00"));
    expect(isPaused(paused!)).toBe(true);
    expect(pauseRunning([paused!], at("11:00"))).toEqual([]);
  });

  test("stopping a running task ends its session and marks it done", () => {
    const [done] = finishTask([task("a", ["09:00-"])], "a", at("10:00"));
    expect(done).toEqual(task("a", ["09:00-10:00"], { status: "done" }));
  });

  test("marking a paused task done doesn't change its sessions", () => {
    const paused = task("a", ["09:00-10:00"]);
    const [done] = finishTask([paused], "a", at("15:00"));
    expect(done!.status).toBe("done");
    expect(done!.sessions).toEqual(paused.sessions);
  });

  test("a task that changed meanwhile can't be resumed or finished", () => {
    const done = task("a", ["09:00-10:00"], { status: "done" });
    expect(() => resumeTask([done], "a", at("11:00"))).toThrow("no longer paused");
    expect(() => resumeTask([task("b", ["09:00-"])], "b", at("11:00"))).toThrow("no longer paused");
    expect(() => finishTask([done], "a", at("11:00"))).toThrow("no longer in progress");
    expect(() => finishTask([], "a", at("11:00"))).toThrow("no longer in progress");
  });

  test("a change wins the merge even if the last copy came from a clock that's ahead", () => {
    const ahead = task("a", ["10:05-"]);
    const after = apply([ahead], pauseRunning([ahead], at("10:00")));
    expect(isRunning(after[0]!)).toBe(false);
    // ...and the session doesn't end before it starts.
    expect(after[0]!.sessions).toEqual([{ start: at("10:05").toISOString(), end: at("10:05").toISOString() }]);
  });
});

describe("actions at an earlier time (--at, --ago)", () => {
  const now = at("12:00");
  const iso = (hhmm: string) => at(hhmm).toISOString();

  test("start: the new session starts then, and the running task is paused then", () => {
    const running = task("a", ["09:00-"]);
    const [paused, started] = startTask([running], { name: "B", project: "Admin" }, now, at("11:15"));
    expect(paused).toMatchObject({ id: "a", sessions: [{ start: iso("09:00"), end: iso("11:15") }], updatedAt: iso("12:00") });
    expect(started).toMatchObject({ name: "B", sessions: [{ start: iso("11:15"), end: null }], updatedAt: iso("12:00") });
    expect(elapsedMs(started!, now)).toBe(45 * MIN);
  });

  test("the running task can't be paused before it started", () => {
    const running = task("a", ["11:30-"]);
    expect(() => startTask([running], { name: "B", project: "Admin" }, now, at("11:15"))).toThrow(
      /"Task a" has been running since .*, which is after /,
    );
    expect(() => pauseRunning([running], now, at("11:15"))).toThrow("has been running since");
    expect(() => finishTask([running], "a", now, at("11:15"))).toThrow("has been running since");
    // Exactly at the start is fine: a zero-length session.
    expect(pauseRunning([running], now, at("11:30"))[0]!.sessions).toEqual([{ start: iso("11:30"), end: iso("11:30") }]);
  });

  test("pause and stop end the session then", () => {
    expect(pauseRunning([task("a", ["09:00-"])], now, at("11:40"))[0]).toMatchObject({
      status: "in_progress",
      sessions: [{ end: iso("11:40") }],
    });
    expect(finishTask([task("a", ["09:00-"])], "a", now, at("11:40"))[0]).toMatchObject({
      status: "done",
      sessions: [{ end: iso("11:40") }],
    });
  });

  test("resume: the new session starts then, but not before the task was paused", () => {
    const paused = task("a", ["09:00-10:00", "10:30-11:00"]);
    const running = task("b", ["11:00-"]);
    const [b, a] = resumeTask([paused, running], "a", now, at("11:20"));
    expect(b!.sessions).toEqual([{ start: iso("11:00"), end: iso("11:20") }]);
    expect(a!.sessions.at(-1)).toEqual({ start: iso("11:20"), end: null });
    expect(() => resumeTask([paused], "a", now, at("10:45"))).toThrow(/"Task a" was last paused at .*, which is after /);
    expect(resumeTask([paused], "a", now, at("11:00"))).toHaveLength(1);
  });
});

describe("corrections", () => {
  const span = (s: string): Session => task("x", [s]).sessions[0]!;

  test("sessionProblem: ends before it starts, or in the future", () => {
    const now = at("12:00");
    expect(sessionProblem(span("10:00-09:59"), [], now)).toBe("A session can't end before it starts");
    expect(sessionProblem(span("10:00-10:00"), [], now)).toBeUndefined();
    expect(sessionProblem(span("11:00-12:01"), [], now)).toBe("A session can't end in the future");
    expect(sessionProblem(span("12:01-"), [], now)).toBe("A session can't start in the future");
    expect(sessionProblem(span("11:00-"), [], now)).toBeUndefined();
  });

  test("sessionProblem: overlaps with the task's other sessions, counting a running one up to now", () => {
    const now = at("12:00");
    const others = [span("09:00-10:00"), span("11:00-")];
    expect(sessionProblem(span("10:00-11:00"), others, now)).toBeUndefined(); // touching is fine
    expect(sessionProblem(span("09:59-10:30"), others, now)).toBe("It overlaps another session of this task");
    expect(sessionProblem(span("11:30-11:45"), others, now)).toBe("It overlaps another session of this task");
    expect(sessionProblem(span("08:00-"), [span("09:00-10:00")], now)).toBe("It overlaps another session of this task");
    expect(sessionProblem(span("09:00-09:00"), [span("09:00-09:00")], now)).toBe("It overlaps another session of this task");
  });

  test("editing saves a newer copy with the changes and sorted sessions", () => {
    const original = task("a", ["09:00-10:00", "11:00-12:00"]);
    const draft = { ...original, name: "Renamed", project: "Admin", sessions: [span("13:00-14:00"), span("08:00-08:30")] };
    const after = apply([original], editTask([original], draft, at("15:00")));
    expect(after).toEqual([
      { ...draft, sessions: [span("08:00-08:30"), span("13:00-14:00")], updatedAt: at("15:00").toISOString() },
    ]);
  });

  test("marking a running task done ends its session; marking it in progress again leaves it paused", () => {
    const running = task("a", ["09:00-"]);
    const done = withStatus(running, "done", at("10:00"));
    expect(done.sessions).toEqual([span("09:00-10:00")]);
    expect(isPaused(withStatus(done, "in_progress", at("11:00")))).toBe(true);
    const [saved] = editTask([running], { ...running, status: "done" }, at("10:30"));
    expect(saved!.sessions).toEqual([span("09:00-10:30")]);
  });

  test("setting an end on the running session pauses the task", () => {
    const running = task("a", ["09:00-"]);
    const [saved] = editTask([running], { ...running, sessions: [span("09:00-09:45")] }, at("10:00"));
    expect(isPaused(saved!)).toBe(true);
  });

  test("invalid drafts are refused", () => {
    const t = task("a", ["09:00-10:00"]);
    expect(() => editTask([t], { ...t, sessions: [] }, at("11:00"))).toThrow("at least one session");
    expect(() => editTask([t], { ...t, sessions: [span("10:00-09:00")] }, at("11:00"))).toThrow("end before it starts");
    expect(() => editTask([t], { ...t, sessions: [span("08:00-"), span("09:00-")] }, at("11:00"))).toThrow("only one");
  });

  test("a task changed or deleted meanwhile isn't overwritten", () => {
    const t = task("a", ["09:00-10:00"]);
    const elsewhere = { ...t, name: "Changed elsewhere", updatedAt: at("10:30").toISOString() };
    expect(() => editTask([elsewhere], { ...t, name: "Mine" }, at("11:00"))).toThrow("changed meanwhile");
    expect(() => editTask([], t, at("11:00"))).toThrow("deleted meanwhile");
    expect(() => deleteTask([elsewhere], t, at("11:00"))).toThrow("changed meanwhile");
  });

  test("deleting appends a deleted copy, and the task disappears", () => {
    const t = task("a", ["09:00-10:00"]);
    const other = task("b", ["10:00-11:00"]);
    const changes = deleteTask([t, other], t, at("12:00"));
    expect(changes).toEqual([{ ...t, deleted: true, updatedAt: at("12:00").toISOString() }]);
    expect(apply([t, other], changes)).toEqual([other]);
  });

  test("overlappingTasks finds other tasks whose time overlaps", () => {
    const edited = task("a", ["09:00-10:00"]);
    const tasks = [edited, task("b", ["09:30-09:45"]), task("c", ["10:00-11:00"]), task("d", ["08:00-"])];
    expect(overlappingTasks(tasks, edited, at("12:00")).map((t) => t.id)).toEqual(["b", "d"]);
  });
});

describe("rounding durations", () => {
  test("each session rounds to the nearest second, so the sessions add up to the total", () => {
    const session = (startMs: number, ms: number) => ({ start: new Date(startMs).toISOString(), end: new Date(startMs + ms).toISOString() });
    const base = at("09:00").getTime();
    const t = task("a", [], { sessions: [session(base, 1_400), session(base + 10_000, 1_400), session(base + 20_000, 1_500)] });
    expect(elapsedMs(t, at("12:00"))).toBe(4_000); // 1 + 1 + 2, not 4.3
    expect(elapsedMs({ ...t, sessions: [{ start: at("09:00").toISOString(), end: null }] }, new Date(base + 2_500))).toBe(3_000);
  });
});

describe("billable rates", () => {
  const now = at("12:00");

  test("a new task has the rate it's given, or no rate at all", () => {
    const started = (rate?: typeof HOURLY) => startTask([], { name: "N", project: "P", rate }, now)[0]!;
    expect(started(HOURLY).rate).toEqual(HOURLY);
    expect(started()).not.toHaveProperty("rate");
  });

  test("the rate stays through pause, resume, finish and edits, and survives the log", () => {
    const t = task("a", ["09:00-"], { rate: HOURLY });
    const [paused] = pauseRunning([t], at("10:00"));
    const [resumed] = resumeTask([paused!], "a", at("11:00"));
    const [done] = finishTask([resumed!], "a", now);
    const [edited] = editTask([done!], { ...done!, name: "Renamed" }, now);
    for (const copy of [paused, resumed, done, edited]) expect(copy!.rate).toEqual(HOURLY);
    expect(parseLog(JSON.stringify(edited) + "\n").records[0]!.rate).toEqual(HOURLY);
  });

  test("an edit can set, change and remove the rate", () => {
    const t = task("a", ["09:00-10:00"]);
    const [set] = editTask([t], { ...t, rate: HOURLY }, now);
    expect(set!.rate).toEqual(HOURLY);
    const flat = { type: "flat", cents: 100 } as const;
    const [changed] = editTask([set!], { ...set!, rate: flat }, now);
    expect(changed!.rate).toEqual(flat);
    const [removed] = editTask([changed!], { ...changed!, rate: undefined }, now);
    expect(JSON.stringify(removed)).not.toContain("rate");
  });

  test("records without a rate are still read, and a damaged rate makes the line unreadable", () => {
    const line = (rate: unknown) => JSON.stringify({ ...task("a", ["09:00-10:00"]), rate }) + "\n";
    expect(parseLog(line(undefined))).toMatchObject({ badLines: [] });
    expect(parseLog(line(HOURLY))).toMatchObject({ badLines: [] });
    for (const bad of [85, null, { type: "daily", cents: 1 }, { type: "flat", cents: 1.5 }, { type: "flat", cents: -1 }, { type: "flat" }]) {
      expect(parseLog(line(bad))).toMatchObject({ records: [], badLines: [1] });
    }
  });

  test("the clone list offers the newest rate of a name and project", () => {
    const older = task("a", ["09:00-10:00"], { name: "N", rate: HOURLY });
    const newer = task("b", ["11:00-11:30"], { name: "N", rate: { type: "flat", cents: 100 } });
    expect(cloneCandidates([older, newer]).map((t) => t.rate)).toEqual([{ type: "flat", cents: 100 }]);
  });
});

describe("taskOption", () => {
  const now = new Date(2026, 11, 27, 15, 0);
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();
  const task = (end: string | null, status: "in_progress" | "done" = "in_progress"): Task => ({
    id: "t",
    name: "DA",
    project: "DA",
    status,
    sessions: [{ start: at(26, 9), end }],
    updatedAt: at(27, 9),
    deleted: false,
  });

  test("says when a paused task was paused, so same-named tasks can be told apart", () => {
    expect(taskOption(task(at(27, 14, 5)), now).hint).toBe("DA · 29:05:00 · paused at 2:05 PM");
    expect(taskOption(task(at(26, 9, 30)), now).hint).toBe("DA · 0:30:00 · paused at 2026-12-26 9:30 AM");
  });

  test("running and done tasks get no pause time", () => {
    expect(taskOption(task(null), now).hint).toBe("DA · 30:00:00");
    expect(taskOption(task(at(26, 10), "done"), now).hint).toBe("DA · 1:00:00");
  });
});
