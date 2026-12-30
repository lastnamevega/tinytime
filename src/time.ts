// Local-time display and entry. Times are stored in UTC and shown and typed in
// local time (PLAN.md, "Data").

import type { Session } from "./tasks";

const pad = (n: number) => String(n).padStart(2, "0");

/** Local date as YYYY-MM-DD. */
export const formatDate = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A 24-hour clock time as "2:30 PM". Times are never shown in 24-hour format. */
const clock = (h: number, mi: number) =>
  `${h % 12 || 12}:${pad(mi)} ${h < 12 ? "AM" : "PM"}`;

/** Local time, such as "2:30 PM". */
export const formatTime = (d: Date) => clock(d.getHours(), d.getMinutes());

/** Local date and time, such as "2026-12-10 2:30 PM", which parseLocalTime accepts. */
export const formatDateTime = (d: Date) => `${formatDate(d)} ${formatTime(d)}`;

/** Local time, with the date if it isn't the same day as `now`. */
export function formatLocal(d: Date, now: Date): string {
  return formatDate(d) === formatDate(now) ? formatTime(d) : formatDateTime(d);
}

/** A session as "2026-12-10 9:00 AM–10:30 AM", with the end date only if it's another day. */
export function formatSession(s: Session): string {
  const start = new Date(s.start);
  if (s.end === null) return `${formatDateTime(start)}–now`;
  const end = new Date(s.end);
  return `${formatDateTime(start)}–${formatDate(end) === formatDate(start) ? formatTime(end) : formatDateTime(end)}`;
}

/** The first moment of a local day. That isn't 00:00 if the clocks skip it. */
export const startOfDay = (d: Date) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** The first moment of the next local day: 23 or 25 hours later when clocks change. */
export const nextDay = (d: Date) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);

export const DATE_FORMAT_HINT = "YYYY-MM-DD";

/** Parses a local date, as the start of that day. Returns an error message instead if it can't. */
export function parseLocalDate(input: string): Date | string {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(input.trim());
  if (!match) return `"${input.trim()}" isn't a date. Use ${DATE_FORMAT_HINT}`;
  const [y, mo, d] = match.slice(1).map(Number) as [number, number, number];
  const date = new Date(y, mo - 1, d);
  if (
    date.getFullYear() !== y ||
    date.getMonth() !== mo - 1 ||
    date.getDate() !== d
  ) {
    return `${match[1]}-${pad(mo)}-${pad(d)} isn't a real date`;
  }
  return date;
}

export const DURATION_HINT = "such as 20m, 1h, 1h30m or 1:30";

/**
 * Parses a duration typed as "20m", "1h", "1h30m" (spaces and "min" are fine)
 * or "1:30", into milliseconds. Returns an error message instead if it can't.
 */
export function parseDuration(input: string): number | string {
  const text = input.trim().toLowerCase().replace(/\s+/g, "");
  if (/^\d+$/.test(text))
    return `"${input.trim()}" needs a unit, ${DURATION_HINT}`;
  const clockLike = /^(\d+):(\d{2})$/.exec(text);
  const units =
    /^(?:(\d+)h(?:ours?|rs?)?)?(?:(\d+)m(?:in(?:utes?|s)?)?)?$/.exec(text);
  let h: number, m: number;
  if (clockLike) [h, m] = clockLike.slice(1).map(Number) as [number, number];
  else if (units && (units[1] || units[2]))
    [h, m] = [Number(units[1] ?? 0), Number(units[2] ?? 0)];
  else return `"${input.trim()}" isn't a duration. Use one ${DURATION_HINT}`;
  if (clockLike && m > 59)
    return `"${input.trim()}" isn't a duration. Use one ${DURATION_HINT}`;
  return (h * 60 + m) * 60_000;
}

export const TIME_FORMAT_HINT = "H:MM AM/PM or YYYY-MM-DD H:MM AM/PM";

/**
 * Parses a local time typed as "HH:MM" (on the same day as `day`) or
 * "YYYY-MM-DD HH:MM". Either can end in AM or PM, and then the minutes are
 * optional ("2pm"). Without AM or PM it's a 24-hour time. Returns an error
 * message instead if it can't.
 */
export function parseLocalTime(input: string, day: Date): Date | string {
  const half = /^(.*\d)\s*([ap])\.?m\.?$/i.exec(input.trim());
  // "2pm" means "2:00pm".
  const text = half
    ? half[1]!.replace(/(^|[ T])(\d{1,2})$/, "$1$2:00")
    : input.trim();
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})$/.exec(text);
  const short = /^(\d{1,2}):(\d{2})$/.exec(text);
  let y: number, mo: number, d: number, h: number, mi: number;
  if (full)
    [y, mo, d, h, mi] = full.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
      number,
    ];
  else if (short) {
    [y, mo, d] = [day.getFullYear(), day.getMonth() + 1, day.getDate()];
    [h, mi] = short.slice(1).map(Number) as [number, number];
  } else return `Use ${TIME_FORMAT_HINT}`;

  if (half) {
    if (h < 1 || h > 12) return "With AM or PM, the hour must be from 1 to 12";
    // 12 AM is midnight and 12 PM is noon.
    h = (h % 12) + (half[2]!.toLowerCase() === "p" ? 12 : 0);
  }

  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59)
    return `Not a valid time. Use ${TIME_FORMAT_HINT}`;
  const date = new Date(y, mo - 1, d, h, mi);
  if (date.getMonth() !== mo - 1 || date.getDate() !== d)
    return `${y}-${pad(mo)}-${pad(d)} isn't a real date`;
  // A time skipped when clocks go forward gets moved by the Date constructor.
  if (date.getHours() !== h || date.getMinutes() !== mi)
    return `${clock(h, mi)} doesn't exist that day (clock change)`;
  return date;
}
