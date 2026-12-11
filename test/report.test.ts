import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { buildReport, formatReport, resolveRange, type DateRange } from "../src/report";
import type { Task } from "../src/tasks";
import { formatDate, nextDay, parseLocalDate, parseLocalTime, startOfDay } from "../src/time";

// A zone with daylight saving, so clock changes can be tested.
const savedTZ = process.env.TZ;
beforeAll(() => void (process.env.TZ = "America/New_York"));
// bun test's default is UTC, even though it leaves TZ unset.
afterAll(() => void (process.env.TZ = savedTZ ?? "UTC"));

const MIN = 60_000;
const HOUR = 60 * MIN;

/** A local time, e.g. at("2026-12-10 09:30"). */
function at(s: string): Date {
  const d = parseLocalTime(s, new Date());
  if (typeof d === "string") throw new Error(d);
  return d;
}

/** Sessions are [start, end] in local time, where a missing end means running. */
function task(name: string, project: string, ...sessions: [string, string?][]): Task {
  return {
    id: crypto.randomUUID(),
    name,
    project,
    status: "in_progress",
    sessions: sessions.map(([start, end]) => ({ start: at(start).toISOString(), end: end ? at(end).toISOString() : null })),
    updatedAt: at(sessions[0]![0]).toISOString(),
    deleted: false,
  };
}

const NOW = "2026-12-11 12:00";
function range(from: string, to = from): DateRange {
  const r = resolveRange({ from, to }, [], at(NOW));
  if (typeof r === "string") throw new Error(r);
  return r;
}
const total = (tasks: Task[], from: string, to = from, now = NOW) => buildReport(tasks, range(from, to), at(now)).totalMs;

describe("local days", () => {
  test("parseLocalDate gives the start of the day, or a message", () => {
    expect((parseLocalDate(" 2026-12-10 ") as Date).toISOString()).toBe("2026-12-10T05:00:00.000Z");
    expect(formatDate(parseLocalDate("2026-1-2") as Date)).toBe("2026-01-02");
    for (const bad of ["", "monday", "12/10/2026", "2026-12", "2026-12-10 09:00"]) {
      expect(parseLocalDate(bad)).toContain("Use YYYY-MM-DD");
    }
    for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-01-00", "0026-01-01"]) {
      expect(parseLocalDate(bad)).toBe(`${bad} isn't a real date`);
    }
  });

  test("days are 23 or 25 hours long when the clocks change", () => {
    const hours = (s: string) => (nextDay(at(s)).getTime() - startOfDay(at(s)).getTime()) / HOUR;
    expect(hours("2026-03-08 12:00")).toBe(23);
    expect(hours("2026-11-01 12:00")).toBe(25);
    expect(hours("2026-12-31 12:00")).toBe(24);
  });
});

describe("resolveRange", () => {
  const tasks = [
    task("B", "P", ["2026-11-20 09:00", "2026-11-20 10:00"]),
    task("A", "P", ["2026-12-01 09:00", "2026-12-01 10:00"], ["2026-10-05 23:30", "2026-10-06 00:30"]),
  ];
  const dates = (from?: string, to?: string, list = tasks) => {
    const r = resolveRange({ from, to }, list, at(NOW));
    return typeof r === "string" ? r : [formatDate(r.from), formatDate(r.to)];
  };

  test("both dates, only a start, and only an end", () => {
    expect(dates("2026-10-01", "2026-12-31")).toEqual(["2026-10-01", "2026-12-31"]);
    expect(dates("2026-01-01")).toEqual(["2026-01-01", "2026-12-11"]);
    expect(dates(undefined, "2026-12-31")).toEqual(["2026-10-05", "2026-12-31"]);
    expect(dates("", "2026-12-11")).toEqual(["2026-10-05", "2026-12-11"]); // a cleared start date
  });

  test("from the first entry, when there is none up to the end date", () => {
    expect(dates(undefined, "2026-09-01")).toEqual(["2026-09-01", "2026-09-01"]);
    expect(dates(undefined, "2026-12-11", [])).toEqual(["2026-12-11", "2026-12-11"]);
  });

  test("rejects bad dates and a start after the end", () => {
    expect(dates("monday")).toContain("isn't a date");
    expect(dates("2026-12-01", "2026-12-32")).toContain("isn't a real date");
    expect(dates("2026-12-12")).toBe("the start date (2026-12-12) is after the end date (2026-12-11)");
  });
});

describe("buildReport", () => {
  test("totals per task and per project, most time first", () => {
    const tasks = [
      task("Invoices", "Admin", ["2026-12-10 08:00", "2026-12-10 08:30"]),
      task("Login", "Website", ["2026-12-10 09:00", "2026-12-10 10:30"], ["2026-12-10 11:00", "2026-12-10 11:15"]),
      task("Footer", "Website", ["2026-12-10 13:00", "2026-12-10 15:00"]),
      task("Elsewhen", "Website", ["2026-12-09 13:00", "2026-12-09 15:00"]),
    ];
    const r = buildReport(tasks, range("2026-12-10"), at(NOW));
    expect(r.totalMs).toBe(255 * MIN);
    expect(r.projects.map((p) => [p.project, p.ms / MIN, p.rows.map((row) => [row.name, row.ms / MIN])])).toEqual([
      ["Website", 225, [["Footer", 120], ["Login", 105]]],
      ["Admin", 30, [["Invoices", 30]]],
    ]);
  });

  test("tasks with the same name and project are separate unless combined, and never combined across projects", () => {
    const tasks = [
      task("Standup", "Website", ["2026-12-09 09:00", "2026-12-09 09:15"]),
      task("Standup", "Website", ["2026-12-10 09:00", "2026-12-10 09:20"]),
      task("Standup", "Admin", ["2026-12-10 10:00", "2026-12-10 10:05"]),
    ];
    const build = (combined?: boolean) => buildReport(tasks, range("2026-12-09", "2026-12-10"), at(NOW), combined);
    const row = (minutes: number, count: number, started: string) => ({
      name: "Standup",
      ms: minutes * MIN,
      tasks: count,
      running: false,
      started: at(started),
    });
    const admin = [row(5, 1, "2026-12-10 10:00")];
    expect(build().projects.map((p) => p.rows)).toEqual([
      [row(20, 1, "2026-12-10 09:00"), row(15, 1, "2026-12-09 09:00")],
      admin,
    ]);
    expect(build(true).projects.map((p) => p.rows)).toEqual([[row(35, 2, "2026-12-09 09:00")], admin]);
    expect(build(true).totalMs).toBe(build().totalMs);
  });

  test("the first and last days are both included, and their neighbours aren't", () => {
    const tasks = [
      task("before", "P", ["2026-12-07 23:00", "2026-12-08 00:00"]),
      task("first", "P", ["2026-12-08 00:00", "2026-12-08 00:01"]),
      task("last", "P", ["2026-12-10 23:58", "2026-12-11 00:00"]),
      task("after", "P", ["2026-12-11 00:00", "2026-12-11 01:00"]),
    ];
    const r = buildReport(tasks, range("2026-12-08", "2026-12-10"), at(NOW));
    expect(r.projects[0]!.rows.map((row) => [row.name, row.ms / MIN])).toEqual([["last", 2], ["first", 1]]);
  });

  test("a session crossing midnight is split between the days", () => {
    const tasks = [task("Late", "P", ["2026-12-09 22:30", "2026-12-10 01:00"])];
    expect(total(tasks, "2026-12-09")).toBe(90 * MIN);
    expect(total(tasks, "2026-12-10")).toBe(60 * MIN);
    expect(total(tasks, "2026-12-09", "2026-12-10")).toBe(150 * MIN);
    expect(total(tasks, "2026-12-11")).toBe(0);
  });

  test("a session longer than the range counts only the range", () => {
    expect(total([task("Long", "P", ["2026-12-01 09:00", "2026-12-11 09:00"])], "2026-12-05", "2026-12-06")).toBe(48 * HOUR);
  });

  test("clocks going forward: the skipped hour isn't counted", () => {
    // 2026-03-08: 02:00 jumps to 03:00.
    expect(total([task("Night", "P", ["2026-03-08 01:00", "2026-03-08 04:00"])], "2026-03-08")).toBe(2 * HOUR);
    const weekend = [task("Long", "P", ["2026-03-07 12:00", "2026-03-09 12:00"])];
    expect(total(weekend, "2026-03-07")).toBe(12 * HOUR);
    expect(total(weekend, "2026-03-08")).toBe(23 * HOUR);
    expect(total(weekend, "2026-03-09")).toBe(12 * HOUR);
  });

  test("clocks going back: the repeated hour is counted twice", () => {
    // 2026-11-01: 02:00 goes back to 01:00.
    expect(total([task("Night", "P", ["2026-11-01 00:30", "2026-11-01 03:00"])], "2026-11-01")).toBe(3.5 * HOUR);
    const weekend = [task("Long", "P", ["2026-10-31 12:00", "2026-11-02 12:00"])];
    expect(total(weekend, "2026-11-01")).toBe(25 * HOUR);
    expect(total(weekend, "2026-10-31", "2026-11-02")).toBe(49 * HOUR);
  });

  test("a running timer counts up to now, and is marked only where its time is", () => {
    const tasks = [task("Now", "P", ["2026-12-09 09:00", "2026-12-09 10:00"], ["2026-12-10 23:00"])];
    const row = (from: string, to = from) => buildReport(tasks, range(from, to), at(NOW)).projects[0]?.rows[0];
    expect(row("2026-12-11")).toMatchObject({ ms: 12 * HOUR, running: true });
    expect(row("2026-12-10")).toMatchObject({ ms: HOUR, running: true });
    expect(row("2026-12-09")).toMatchObject({ ms: HOUR, running: false });
    expect(row("2026-12-12")).toBeUndefined(); // hasn't got there yet
  });

  test("a timer started this moment, or by a clock that's ahead, shows as 0:00", () => {
    for (const start of [NOW, "2026-12-11 12:05", "2026-12-11 00:00"]) {
      const now = start === "2026-12-11 00:00" ? start : NOW;
      const r = buildReport([task("New", "P", [start])], range("2026-12-11"), at(now));
      expect(r.projects[0]!.rows).toEqual([{ name: "New", ms: 0, tasks: 1, running: true, started: at(start) }]);
    }
  });
});

describe("formatReport", () => {
  test("the date range, projects with their tasks, and the total", () => {
    const tasks = [
      task("Login", "Website", ["2026-12-09 09:00", "2026-12-09 19:30"]),
      task("Login", "Website", ["2026-12-11 11:00"]),
      task("Invoices", "Admin", ["2026-12-10 08:00", "2026-12-10 08:05"]),
    ];
    const lines = (combined: boolean) => formatReport(buildReport(tasks, range("2026-12-09", "2026-12-11"), at(NOW), combined));
    const rest = ["", "0:05  Admin", "└─ 0:05  Invoices", "", "11:35  Total"];
    expect(lines(false)).toEqual([
      "Report: 2026-12-09 to 2026-12-11",
      "",
      "11:30  Website",
      "├─ 10:30  Login (started 2026-12-09 9:00 AM)",
      "└─  1:00  Login (started 2026-12-11 11:00 AM, running)",
      ...rest,
    ]);
    expect(lines(true)).toEqual([
      "Report: 2026-12-09 to 2026-12-11",
      "",
      "11:30  Website",
      "└─ 11:30  Login (2 tasks, running)",
      ...rest,
    ]);
  });

  test("totals are exact: seconds count even though they aren't shown", () => {
    const tasks = ["A", "B"].map((name) => {
      const t = task(name, "P", ["2026-12-10 09:00", "2026-12-10 09:30"]);
      const end = new Date(at("2026-12-10 09:30").getTime() + 40_000).toISOString();
      return { ...t, sessions: [{ ...t.sessions[0]!, end }] };
    });
    expect(formatReport(buildReport(tasks, range("2026-12-10"), at(NOW))).slice(2)).toEqual([
      "1:01  P",
      "├─ 0:30  A",
      "└─ 0:30  B",
      "",
      "1:01  Total",
    ]);
  });

  test("an empty report still shows its dates", () => {
    expect(formatReport(buildReport([], range("2026-12-09"), at(NOW)))).toEqual([
      "Report: 2026-12-09 to 2026-12-09",
      "",
      "No time was tracked.",
    ]);
  });
});
