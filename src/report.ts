// tt report: time and billable amounts per task and per project for a range of
// local dates.

import { amountCents, formatMoney, formatRate } from "./billing";
import { formatElapsed, roundToSecond, type ReportOptions } from "./cli";
import type { Task } from "./tasks";
import {
  DATE_FORMAT_HINT,
  formatDate,
  formatDateTime,
  nextDay,
  parseLocalDate,
  startOfDay,
} from "./time";
import { Exit, openMenu, print } from "./ui";

/** Local midnight at the start of the first and last day. Both days are included. */
export interface DateRange {
  from: Date;
  to: Date;
}

export interface ReportRow {
  name: string;
  ms: number;
  /** How many tasks this row adds together. Always 1 unless combined. */
  tasks: number;
  running: boolean;
  /** When the task's first session started, which may be before the range. */
  started: Date;
  /** The billable amount. Left out if none of the row's tasks has a rate. */
  cents?: number;
  /** The different rates of the row's tasks, as shown. */
  rates?: string[];
}

export interface ReportProject {
  project: string;
  ms: number;
  cents?: number;
  rows: ReportRow[];
}

export interface Report {
  range: DateRange;
  totalMs: number;
  totalCents?: number;
  /** Most time first, and so are the rows in each project. */
  projects: ReportProject[];
}

export async function report(tasks: Task[], options: ReportOptions) {
  if (options.from !== undefined || options.to !== undefined) {
    const range = resolveRange(options, tasks, new Date());
    if (typeof range === "string") throw new Exit(`report: ${range}`, 2);
    return print(
      formatReport(buildReport(tasks, range, new Date(), options.combined)),
    );
  }

  const menu = await openMenu(
    "report",
    'Or give the dates, such as "tt report --from 2026-01-01".',
  );
  const opened = new Date();
  const today = formatDate(opened);
  const problem = (o: ReportOptions) => {
    const range = resolveRange(o, tasks, opened);
    return typeof range === "string" ? range : undefined;
  };
  // The start is checked on its own first: the end isn't known yet.
  const checkStart = (v: string) => {
    const date = v.trim() ? parseLocalDate(v) : undefined;
    return typeof date === "string" ? date : undefined;
  };
  const from = await menu.input(
    `Start date (${DATE_FORMAT_HINT}, or empty for the first entry)`,
    checkStart,
    {
      initialValue: today,
      placeholder: "first entry",
    },
  );
  const to = await menu.input(
    `End date (${DATE_FORMAT_HINT})`,
    (v) => problem({ from, to: v.trim() || today }),
    {
      initialValue: today,
      placeholder: today,
    },
  );
  const combined =
    options.combined ??
    (await menu.confirm("Combine tasks with the same name and project?"));
  const range = resolveRange(
    { from, to: to || today },
    tasks,
    opened,
  ) as DateRange; // checked above
  menu.close(formatReport(buildReport(tasks, range, new Date(), combined)));
}

/**
 * The dates to cover, or an error message. No start means from the first
 * entry if there is an end; no end means through today.
 */
export function resolveRange(
  { from, to }: ReportOptions,
  tasks: Task[],
  now: Date,
): DateRange | string {
  const last = to ? parseLocalDate(to) : startOfDay(now);
  if (typeof last === "string") return last;
  if (!from) {
    const starts = tasks.flatMap((t) =>
      t.sessions.map((s) => Date.parse(s.start)),
    );
    const first = starts.reduce((a, b) => Math.min(a, b), last.getTime());
    return { from: startOfDay(new Date(first)), to: last };
  }
  const first = parseLocalDate(from);
  if (typeof first === "string") return first;
  if (first > last)
    return `the start date (${formatDate(first)}) is after the end date (${formatDate(last)})`;
  return { from: first, to: last };
}

/**
 * Each task gets its own row, unless `combined` adds up those with the same name and project.
 *
 * Each session's time inside the range is rounded to the nearest second, so
 * rows add up exactly to their project and the projects to the total.
 *
 * An hourly rate bills the time inside the range. In a combined row, the time
 * at each rate is added up before it's priced, so the row's amount is its time
 * at its rate. A flat rate counts once, in the range with the day the task
 * started, so reports for back-to-back periods never bill it twice. Projects
 * and the total add up their rows' amounts.
 */
export function buildReport(
  tasks: Task[],
  range: DateRange,
  now: Date,
  combined = false,
): Report {
  const rangeStart = range.from.getTime();
  const rangeEnd = nextDay(range.to).getTime();
  const projects = new Map<string, Map<string, ReportRow>>();
  const billing = new Map<
    string,
    { flatCents: number; hourlyMs: Map<number, number> }
  >();

  for (const task of tasks) {
    let ms = 0;
    let included = false;
    let running = false;
    for (const s of task.sessions) {
      const start = Date.parse(s.start);
      // Never before the start, in case another computer's clock is ahead.
      const end = Math.max(
        start,
        s.end === null ? now.getTime() : Date.parse(s.end),
      );
      // The second part keeps a timer started this very moment.
      if (start >= rangeEnd || (end <= rangeStart && start < rangeStart))
        continue;
      included = true;
      running ||= s.end === null;
      ms += roundToSecond(
        Math.min(end, rangeEnd) - Math.max(start, rangeStart),
      );
    }
    if (!included) continue;

    let rows = projects.get(task.project);
    if (!rows) projects.set(task.project, (rows = new Map()));
    const key = combined ? task.name : task.id;
    const started = Math.min(...task.sessions.map((s) => Date.parse(s.start)));
    const row = rows.get(key);
    const flatElsewhere = task.rate?.type === "flat" && started < rangeStart;
    const rate =
      task.rate &&
      formatRate(task.rate) +
        (flatElsewhere ? `, counted on ${formatDate(new Date(started))}` : "");
    const billingKey = JSON.stringify([task.project, key]);
    const billed = billing.get(billingKey) ?? {
      flatCents: 0,
      hourlyMs: new Map<number, number>(),
    };
    billing.set(billingKey, billed);
    if (task.rate?.type === "hourly")
      billed.hourlyMs.set(
        task.rate.cents,
        (billed.hourlyMs.get(task.rate.cents) ?? 0) + ms,
      );
    else if (task.rate && !flatElsewhere) billed.flatCents += task.rate.cents;
    const hourlyCents = [...billed.hourlyMs].reduce(
      (total, [cents, t]) => total + amountCents({ type: "hourly", cents }, t),
      0,
    );
    rows.set(key, {
      name: task.name,
      ms: (row?.ms ?? 0) + ms,
      tasks: (row?.tasks ?? 0) + 1,
      running: running || (row?.running ?? false),
      started: new Date(Math.min(started, row?.started.getTime() ?? started)),
      cents: task.rate ? billed.flatCents + hourlyCents : row?.cents,
      rates: rate ? [...new Set([...(row?.rates ?? []), rate])] : row?.rates,
    });
  }

  const sum = (items: { ms: number }[]) =>
    items.reduce((total, i) => total + i.ms, 0);
  const sumCents = (items: { cents?: number }[]) =>
    items.some((i) => i.cents !== undefined)
      ? items.reduce((total, i) => total + (i.cents ?? 0), 0)
      : undefined;
  const result = [...projects].map(([project, byKey]) => {
    const rows = [...byKey.values()].sort(
      (a, b) =>
        b.ms - a.ms ||
        a.name.localeCompare(b.name) ||
        a.started.getTime() - b.started.getTime(),
    );
    return { project, ms: sum(rows), cents: sumCents(rows), rows };
  });
  result.sort((a, b) => b.ms - a.ms || a.project.localeCompare(b.project));
  return {
    range,
    totalMs: sum(result),
    totalCents: sumCents(result),
    projects: result,
  };
}

/**
 * A tree: each project's time, with the task times that add up to it branching
 * off below. Times and amounts come before names, so long names don't break
 * the columns. Without any rates, there is no amount column.
 */
export function formatReport({
  range,
  totalMs,
  totalCents,
  projects,
}: Report): string[] {
  const heading = `Report: ${formatDate(range.from)} to ${formatDate(range.to)}`;
  if (!projects.length) return [heading, "", "No time was tracked."];
  return [
    heading,
    "",
    ...projects.flatMap((p) => [
      `${formatElapsed(p.ms)}  ${amount(p.cents)}${p.project}`,
      ...p.rows.map((r, i) => formatRow(r, i, p.rows)),
      "",
    ]),
    `${formatElapsed(totalMs)}  ${amount(totalCents)}Total`,
  ];
}

const amount = (cents?: number) =>
  cents === undefined ? "" : `${formatMoney(cents)}  `;

function formatRow(r: ReportRow, i: number, rows: ReportRow[]): string {
  const branch = i === rows.length - 1 ? "└─" : "├─";
  const width = formatElapsed(rows[0]!.ms).length; // the first row has the most time
  const amountWidth = Math.max(...rows.map((o) => amount(o.cents).length));
  const notes = [
    r.tasks > 1 ? `${r.tasks} tasks` : "",
    // Tells tasks with the same name apart.
    rows.some((o) => o !== r && o.name === r.name)
      ? `started ${formatDateTime(r.started)}`
      : "",
    r.running ? "running" : "",
    ...(r.rates ?? []),
  ].filter(Boolean);
  return `${branch} ${formatElapsed(r.ms).padStart(width)}  ${amount(r.cents).padStart(amountWidth)}${r.name}${notes.length ? ` (${notes.join(", ")})` : ""}`;
}
