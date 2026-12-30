import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  buildReport,
  formatReport,
  resolveRange,
  type DateRange,
} from "../src/report";
import type { Task } from "../src/tasks";
import {
  formatDate,
  nextDay,
  parseLocalDate,
  parseLocalTime,
  startOfDay,
} from "../src/time";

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
function task(
  name: string,
  project: string,
  ...sessions: [string, string?][]
): Task {
  return {
    id: crypto.randomUUID(),
    name,
    project,
    status: "in_progress",
    sessions: sessions.map(([start, end]) => ({
      start: at(start).toISOString(),
      end: end ? at(end).toISOString() : null,
    })),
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
const total = (tasks: Task[], from: string, to = from, now = NOW) =>
  buildReport(tasks, range(from, to), at(now)).totalMs;

describe("local days", () => {
  test("parseLocalDate gives the start of the day, or a message", () => {
    expect((parseLocalDate(" 2026-12-10 ") as Date).toISOString()).toBe(
      "2026-12-10T05:00:00.000Z",
    );
    expect(formatDate(parseLocalDate("2026-1-2") as Date)).toBe("2026-01-02");
    for (const bad of [
      "",
      "monday",
      "12/10/2026",
      "2026-12",
      "2026-12-10 09:00",
    ]) {
      expect(parseLocalDate(bad)).toContain("Use YYYY-MM-DD");
    }
    for (const bad of [
      "2026-02-30",
      "2026-13-01",
      "2026-00-10",
      "2026-01-00",
      "0026-01-01",
    ]) {
      expect(parseLocalDate(bad)).toBe(`${bad} isn't a real date`);
    }
  });

  test("days are 23 or 25 hours long when the clocks change", () => {
    const hours = (s: string) =>
      (nextDay(at(s)).getTime() - startOfDay(at(s)).getTime()) / HOUR;
    expect(hours("2026-03-08 12:00")).toBe(23);
    expect(hours("2026-11-01 12:00")).toBe(25);
    expect(hours("2026-12-31 12:00")).toBe(24);
  });
});

describe("resolveRange", () => {
  // Built inside each test: describe bodies run before beforeAll sets the zone.
  const tasks = () => [
    task("B", "P", ["2026-11-20 09:00", "2026-11-20 10:00"]),
    task(
      "A",
      "P",
      ["2026-12-01 09:00", "2026-12-01 10:00"],
      ["2026-10-05 23:30", "2026-10-06 00:30"],
    ),
  ];
  const dates = (from?: string, to?: string, list = tasks()) => {
    const r = resolveRange({ from, to }, list, at(NOW));
    return typeof r === "string" ? r : [formatDate(r.from), formatDate(r.to)];
  };

  test("both dates, only a start, and only an end", () => {
    expect(dates("2026-10-01", "2026-12-31")).toEqual([
      "2026-10-01",
      "2026-12-31",
    ]);
    expect(dates("2026-01-01")).toEqual(["2026-01-01", "2026-12-11"]);
    expect(dates(undefined, "2026-12-31")).toEqual([
      "2026-10-05",
      "2026-12-31",
    ]);
    expect(dates("", "2026-12-11")).toEqual(["2026-10-05", "2026-12-11"]); // a cleared start date
  });

  test("from the first entry, when there is none up to the end date", () => {
    expect(dates(undefined, "2026-09-01")).toEqual([
      "2026-09-01",
      "2026-09-01",
    ]);
    expect(dates(undefined, "2026-12-11", [])).toEqual([
      "2026-12-11",
      "2026-12-11",
    ]);
  });

  test("rejects bad dates and a start after the end", () => {
    expect(dates("monday")).toContain("isn't a date");
    expect(dates("2026-12-01", "2026-12-32")).toContain("isn't a real date");
    expect(dates("2026-12-12")).toBe(
      "the start date (2026-12-12) is after the end date (2026-12-11)",
    );
  });
});

describe("buildReport", () => {
  test("totals per task and per project, most time first", () => {
    const tasks = [
      task("Invoices", "Admin", ["2026-12-10 08:00", "2026-12-10 08:30"]),
      task(
        "Login",
        "Website",
        ["2026-12-10 09:00", "2026-12-10 10:30"],
        ["2026-12-10 11:00", "2026-12-10 11:15"],
      ),
      task("Footer", "Website", ["2026-12-10 13:00", "2026-12-10 15:00"]),
      task("Elsewhen", "Website", ["2026-12-09 13:00", "2026-12-09 15:00"]),
    ];
    const r = buildReport(tasks, range("2026-12-10"), at(NOW));
    expect(r.totalMs).toBe(255 * MIN);
    expect(
      r.projects.map((p) => [
        p.project,
        p.ms / MIN,
        p.rows.map((row) => [row.name, row.ms / MIN]),
      ]),
    ).toEqual([
      [
        "Website",
        225,
        [
          ["Footer", 120],
          ["Login", 105],
        ],
      ],
      ["Admin", 30, [["Invoices", 30]]],
    ]);
  });

  test("tasks with the same name and project are separate unless combined, and never combined across projects", () => {
    const tasks = [
      task("Standup", "Website", ["2026-12-09 09:00", "2026-12-09 09:15"]),
      task("Standup", "Website", ["2026-12-10 09:00", "2026-12-10 09:20"]),
      task("Standup", "Admin", ["2026-12-10 10:00", "2026-12-10 10:05"]),
    ];
    const build = (combined?: boolean) =>
      buildReport(tasks, range("2026-12-09", "2026-12-10"), at(NOW), combined);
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
    expect(build(true).projects.map((p) => p.rows)).toEqual([
      [row(35, 2, "2026-12-09 09:00")],
      admin,
    ]);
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
    expect(r.projects[0]!.rows.map((row) => [row.name, row.ms / MIN])).toEqual([
      ["last", 2],
      ["first", 1],
    ]);
  });

  test("a session crossing midnight is split between the days", () => {
    const tasks = [task("Late", "P", ["2026-12-09 22:30", "2026-12-10 01:00"])];
    expect(total(tasks, "2026-12-09")).toBe(90 * MIN);
    expect(total(tasks, "2026-12-10")).toBe(60 * MIN);
    expect(total(tasks, "2026-12-09", "2026-12-10")).toBe(150 * MIN);
    expect(total(tasks, "2026-12-11")).toBe(0);
  });

  test("a session longer than the range counts only the range", () => {
    expect(
      total(
        [task("Long", "P", ["2026-12-01 09:00", "2026-12-11 09:00"])],
        "2026-12-05",
        "2026-12-06",
      ),
    ).toBe(48 * HOUR);
  });

  test("clocks going forward: the skipped hour isn't counted", () => {
    // 2026-03-08: 02:00 jumps to 03:00.
    expect(
      total(
        [task("Night", "P", ["2026-03-08 01:00", "2026-03-08 04:00"])],
        "2026-03-08",
      ),
    ).toBe(2 * HOUR);
    const weekend = [
      task("Long", "P", ["2026-03-07 12:00", "2026-03-09 12:00"]),
    ];
    expect(total(weekend, "2026-03-07")).toBe(12 * HOUR);
    expect(total(weekend, "2026-03-08")).toBe(23 * HOUR);
    expect(total(weekend, "2026-03-09")).toBe(12 * HOUR);
  });

  test("clocks going back: the repeated hour is counted twice", () => {
    // 2026-11-01: 02:00 goes back to 01:00.
    expect(
      total(
        [task("Night", "P", ["2026-11-01 00:30", "2026-11-01 03:00"])],
        "2026-11-01",
      ),
    ).toBe(3.5 * HOUR);
    const weekend = [
      task("Long", "P", ["2026-10-31 12:00", "2026-11-02 12:00"]),
    ];
    expect(total(weekend, "2026-11-01")).toBe(25 * HOUR);
    expect(total(weekend, "2026-10-31", "2026-11-02")).toBe(49 * HOUR);
  });

  test("a running timer counts up to now, and is marked only where its time is", () => {
    const tasks = [
      task(
        "Now",
        "P",
        ["2026-12-09 09:00", "2026-12-09 10:00"],
        ["2026-12-10 23:00"],
      ),
    ];
    const row = (from: string, to = from) =>
      buildReport(tasks, range(from, to), at(NOW)).projects[0]?.rows[0];
    expect(row("2026-12-11")).toMatchObject({ ms: 12 * HOUR, running: true });
    expect(row("2026-12-10")).toMatchObject({ ms: HOUR, running: true });
    expect(row("2026-12-09")).toMatchObject({ ms: HOUR, running: false });
    expect(row("2026-12-12")).toBeUndefined(); // hasn't got there yet
  });

  test("a timer started this moment, or by a clock that's ahead, shows as 0:00", () => {
    for (const start of [NOW, "2026-12-11 12:05", "2026-12-11 00:00"]) {
      const now = start === "2026-12-11 00:00" ? start : NOW;
      const r = buildReport(
        [task("New", "P", [start])],
        range("2026-12-11"),
        at(now),
      );
      expect(r.projects[0]!.rows).toEqual([
        { name: "New", ms: 0, tasks: 1, running: true, started: at(start) },
      ]);
    }
  });
});

describe("billable amounts", () => {
  test("a shown time and its amount agree: both use the time rounded to the nearest second", () => {
    const t = task("Login", "P", ["2026-12-10 09:00", "2026-12-10 10:30"]);
    const lines = (extraMs: number) => {
      const end = new Date(
        at("2026-12-10 10:30").getTime() + extraMs,
      ).toISOString();
      const billable = {
        ...t,
        rate: { type: "hourly" as const, cents: 8500 },
        sessions: [{ ...t.sessions[0]!, end }],
      };
      return formatReport(
        buildReport([billable], range("2026-12-10"), at(NOW)),
      ).slice(2, 4);
    };
    expect(lines(40_499)).toEqual([
      "1:30:40  $128.44  P",
      "└─ 1:30:40  $128.44  Login ($85.00/hr)",
    ]);
    expect(lines(40_500)).toEqual([
      "1:30:41  $128.47  P",
      "└─ 1:30:41  $128.47  Login ($85.00/hr)",
    ]);
  });

  const hourly = (cents: number) => ({
    rate: { type: "hourly" as const, cents },
  });
  const flat = (cents: number) => ({ rate: { type: "flat" as const, cents } });
  const billed = (t: Task, rate: { rate: Task["rate"] }) => ({ ...t, ...rate });

  test("an hourly rate bills the time inside the range, seconds included", () => {
    const t = billed(
      task("Login", "P", ["2026-12-09 23:00", "2026-12-10 02:00"]),
      hourly(8500),
    );
    const report = (from: string, to = from) =>
      buildReport([t], range(from, to), at(NOW));
    expect(report("2026-12-09", "2026-12-10").totalCents).toBe(25500);
    expect(report("2026-12-09").totalCents).toBe(8500);
    expect(report("2026-12-10").projects[0]).toMatchObject({
      cents: 17000,
      rows: [{ cents: 17000, rates: ["$85.00/hr"] }],
    });
    const start = at("2026-12-10 09:00");
    const seconds = {
      ...t,
      sessions: [
        {
          start: start.toISOString(),
          end: new Date(start.getTime() + 100_000).toISOString(),
        },
      ],
    };
    expect(
      buildReport([seconds], range("2026-12-10"), at(NOW)).totalCents,
    ).toBe(236); // 100 s at $85/hr = $2.3611
  });

  test("a running timer bills up to now", () => {
    const t = billed(task("Now", "P", ["2026-12-11 11:30"]), hourly(10000));
    expect(buildReport([t], range("2026-12-11"), at(NOW)).totalCents).toBe(
      5000,
    );
  });

  test("a flat rate counts once across back-to-back ranges, in the one where the task started", () => {
    const t = billed(
      task(
        "Redesign",
        "P",
        ["2026-11-30 09:00", "2026-11-30 10:00"],
        ["2026-12-02 09:00", "2026-12-02 10:00"],
      ),
      flat(50000),
    );
    const november = buildReport(
      [t],
      range("2026-11-01", "2026-11-30"),
      at(NOW),
    );
    const december = buildReport(
      [t],
      range("2026-12-01", "2026-12-31"),
      at(NOW),
    );
    const both = buildReport([t], range("2026-11-01", "2026-12-31"), at(NOW));
    expect(november.totalCents).toBe(50000);
    expect(december.totalCents).toBe(0);
    expect(both.totalCents).toBe(50000);
    expect(formatReport(december).slice(2)).toEqual([
      "1:00:00  $0.00  P",
      "└─ 1:00:00  $0.00  Redesign ($500.00 flat, counted on 2026-11-30)",
      "",
      "1:00:00  $0.00  Total",
    ]);
  });

  test("a flat task outside the range isn't in the report at all", () => {
    const t = billed(
      task("Redesign", "P", ["2026-11-30 09:00", "2026-11-30 10:00"]),
      flat(50000),
    );
    expect(buildReport([t], range("2026-12-01"), at(NOW))).toMatchObject({
      totalCents: undefined,
      projects: [],
    });
  });

  test("a line's amount is its own time at its rate, and totals add up the lines", () => {
    // 10 minutes at $0.10/hr is 1.67 cents, so 2 cents a line. 30 minutes on one line is 5 cents.
    const tasks = [9, 10, 11].map((h) =>
      billed(
        task("Tiny", "P", [`2026-12-10 ${h}:00`, `2026-12-10 ${h}:10`]),
        hourly(10),
      ),
    );
    const build = (combined: boolean) =>
      buildReport(tasks, range("2026-12-10"), at(NOW), combined);
    expect(build(false).projects[0]!.rows.map((r) => r.cents)).toEqual([
      2, 2, 2,
    ]);
    expect(build(false).totalCents).toBe(6);
    expect(build(true).projects[0]!.rows).toMatchObject([
      { ms: 30 * MIN, cents: 5, tasks: 3, rates: ["$0.10/hr"] },
    ]);
    expect(build(true).totalCents).toBe(5);
  });

  test("a combined row lists each different rate", () => {
    const tasks = [
      billed(
        task("Job", "P", ["2026-12-10 09:00", "2026-12-10 10:00"]),
        hourly(8500),
      ),
      billed(
        task("Job", "P", ["2026-12-10 11:00", "2026-12-10 12:00"]),
        hourly(8500),
      ),
      billed(
        task("Job", "P", ["2026-12-10 13:00", "2026-12-10 14:00"]),
        flat(50000),
      ),
      task("Job", "P", ["2026-12-10 15:00", "2026-12-10 16:00"]),
    ];
    expect(
      formatReport(
        buildReport(tasks, range("2026-12-10"), at(NOW), true),
      ).slice(2),
    ).toEqual([
      "4:00:00  $670.00  P",
      "└─ 4:00:00  $670.00  Job (4 tasks, $85.00/hr, $500.00 flat)",
      "",
      "4:00:00  $670.00  Total",
    ]);
  });

  test("the amount column lines up, and only billable lines have an amount", () => {
    const tasks = [
      billed(
        task("Redesign", "Website", ["2026-12-10 08:00", "2026-12-10 20:00"]),
        flat(150000),
      ),
      billed(
        task("Login", "Website", ["2026-12-10 09:00", "2026-12-10 10:30"]),
        hourly(8500),
      ),
      task("Meeting", "Website", ["2026-12-10 11:00", "2026-12-10 11:45"]),
      task("Invoices", "Admin", ["2026-12-10 12:00", "2026-12-10 12:10"]),
    ];
    expect(
      formatReport(buildReport(tasks, range("2026-12-10"), at(NOW))).slice(2),
    ).toEqual([
      "14:15:00  $1,627.50  Website",
      "├─ 12:00:00  $1,500.00  Redesign ($1,500.00 flat)",
      "├─  1:30:00    $127.50  Login ($85.00/hr)",
      "└─  0:45:00             Meeting",
      "",
      "0:10:00  Admin",
      "└─ 0:10:00  Invoices",
      "",
      "14:25:00  $1,627.50  Total",
    ]);
  });

  test("a report with no rates has no amounts", () => {
    const r = buildReport(
      [task("A", "P", ["2026-12-10 09:00", "2026-12-10 10:00"])],
      range("2026-12-10"),
      at(NOW),
    );
    expect(r.totalCents).toBeUndefined();
    expect(formatReport(r).join("\n")).not.toContain("$");
  });
});

describe("formatReport", () => {
  test("the date range, projects with their tasks, and the total", () => {
    const tasks = [
      task("Login", "Website", ["2026-12-09 09:00", "2026-12-09 19:30"]),
      task("Login", "Website", ["2026-12-11 11:00"]),
      task("Invoices", "Admin", ["2026-12-10 08:00", "2026-12-10 08:05"]),
    ];
    const lines = (combined: boolean) =>
      formatReport(
        buildReport(
          tasks,
          range("2026-12-09", "2026-12-11"),
          at(NOW),
          combined,
        ),
      );
    const rest = [
      "",
      "0:05:00  Admin",
      "└─ 0:05:00  Invoices",
      "",
      "11:35:00  Total",
    ];
    expect(lines(false)).toEqual([
      "Report: 2026-12-09 to 2026-12-11",
      "",
      "11:30:00  Website",
      "├─ 10:30:00  Login (started 2026-12-09 9:00 AM)",
      "└─  1:00:00  Login (started 2026-12-11 11:00 AM, running)",
      ...rest,
    ]);
    expect(lines(true)).toEqual([
      "Report: 2026-12-09 to 2026-12-11",
      "",
      "11:30:00  Website",
      "└─ 11:30:00  Login (2 tasks, running)",
      ...rest,
    ]);
  });

  test("times round to the nearest second, and the lines add up exactly to the totals", () => {
    const tasks = ["A", "B"].map((name) => {
      const t = task(name, "P", ["2026-12-10 09:00", "2026-12-10 09:30"]);
      const end = new Date(
        at("2026-12-10 09:30").getTime() + 40_500,
      ).toISOString();
      return { ...t, sessions: [{ ...t.sessions[0]!, end }] };
    });
    expect(
      formatReport(buildReport(tasks, range("2026-12-10"), at(NOW))).slice(2),
    ).toEqual([
      "1:01:22  P",
      "├─ 0:30:41  A",
      "└─ 0:30:41  B",
      "",
      "1:01:22  Total",
    ]);
  });

  test("an empty report still shows its dates", () => {
    expect(formatReport(buildReport([], range("2026-12-09"), at(NOW)))).toEqual(
      ["Report: 2026-12-09 to 2026-12-09", "", "No time was tracked."],
    );
  });
});
