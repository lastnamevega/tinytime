import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { formatDateTime, formatSession, parseLocalTime } from "../src/time";

// A zone with daylight saving, so clock changes can be tested.
const savedTZ = process.env.TZ;
beforeAll(() => void (process.env.TZ = "America/New_York"));
// bun test's default is UTC, even though it leaves TZ unset.
afterAll(() => void (process.env.TZ = savedTZ ?? "UTC"));

const day = () => new Date(2026, 11, 10, 15, 45); // 2026-12-10 15:45 local

describe("parseLocalTime", () => {
  test("HH:MM is on the given day, in local time", () => {
    const d = parseLocalTime("9:05", day()) as Date;
    expect(formatDateTime(d)).toBe("2026-12-10 09:05");
    expect(d.toISOString()).toBe("2026-12-10T14:05:00.000Z");
  });

  test("a full date and time", () => {
    expect(formatDateTime(parseLocalTime(" 2026-12-09 23:30 ", day()) as Date)).toBe("2026-12-09 23:30");
    expect(formatDateTime(parseLocalTime("2026-1-2T07:00", day()) as Date)).toBe("2026-01-02 07:00");
  });

  test("rejects anything else with a message", () => {
    for (const bad of ["", "9", "9.30", "930", "yesterday 9:00", "2026-12-10", "12/10 9:00"]) {
      expect(parseLocalTime(bad, day())).toBe("Use HH:MM or YYYY-MM-DD HH:MM");
    }
    for (const bad of ["24:00", "12:60", "2026-13-01 09:00", "2026-00-01 09:00"]) {
      expect(parseLocalTime(bad, day())).toContain("Not a valid time");
    }
    expect(parseLocalTime("2026-02-30 09:00", day())).toBe("2026-02-30 isn't a real date");
  });

  test("a time skipped when clocks go forward is rejected", () => {
    // 2026-03-08: 02:00 jumps to 03:00 in New York.
    expect(parseLocalTime("2026-03-08 02:30", day())).toContain("doesn't exist that day");
    expect(formatDateTime(parseLocalTime("2026-03-08 03:30", day()) as Date)).toBe("2026-03-08 03:30");
  });

  test("round-trips through formatDateTime across a clock change", () => {
    for (const s of ["2026-03-07 23:59", "2026-03-08 01:59", "2026-11-01 00:30", "2026-11-01 03:00"]) {
      expect(formatDateTime(parseLocalTime(s, day()) as Date)).toBe(s);
    }
  });
});

describe("formatSession", () => {
  const iso = (s: string) => (parseLocalTime(s, day()) as Date).toISOString();
  test("same day, crossing midnight, and running", () => {
    expect(formatSession({ start: iso("2026-12-10 09:00"), end: iso("2026-12-10 10:30") })).toBe("2026-12-10 09:00–10:30");
    expect(formatSession({ start: iso("2026-12-10 23:00"), end: iso("2026-12-11 01:00") })).toBe(
      "2026-12-10 23:00–2026-12-11 01:00",
    );
    expect(formatSession({ start: iso("2026-12-10 09:00"), end: null })).toBe("2026-12-10 09:00–now");
  });
});
