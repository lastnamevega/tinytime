import { describe, expect, test } from "bun:test";
import {
  amountCents,
  formatMoney,
  formatRate,
  parseRate,
  type Rate,
} from "../src/billing";

const HOUR = 3_600_000;

describe("parseRate", () => {
  test("hourly forms", () => {
    for (const text of [
      "85/hr",
      "85/h",
      "85/hour",
      "$85/hr",
      " $85 / HR ",
      "85 per hour",
      "85 hourly",
      "85.00/hr",
    ]) {
      expect(parseRate(text)).toEqual({ type: "hourly", cents: 8500 });
    }
  });

  test("flat forms", () => {
    for (const text of ["500 flat", "$500 flat", "500flat", "$500.00 FLAT"]) {
      expect(parseRate(text)).toEqual({ type: "flat", cents: 50000 });
    }
  });

  test("cents are exact, and thousands can have commas", () => {
    expect(parseRate("19.99/hr")).toEqual({ type: "hourly", cents: 1999 });
    expect(parseRate("0.07/hr")).toEqual({ type: "hourly", cents: 7 });
    expect(parseRate("85.5/hr")).toEqual({ type: "hourly", cents: 8550 });
    expect(parseRate("$1,234,567.89 flat")).toEqual({
      type: "flat",
      cents: 123456789,
    });
  });

  test("a number without /hr or flat isn't guessed", () => {
    for (const text of ["85", "$85.50"])
      expect(parseRate(text)).toContain("needs to say /hr or flat");
  });

  test("rejects anything else with a message", () => {
    for (const text of [
      "",
      "abc",
      "flat",
      "/hr",
      "-5/hr",
      "85.123/hr",
      "1,50/hr",
      "85.",
      "85/day",
      "5e3 flat",
      "€85/hr",
    ]) {
      expect(parseRate(text)).toContain("isn't a rate");
    }
    expect(parseRate("0/hr")).toContain("more than $0");
    expect(parseRate("$0.00 flat")).toContain("more than $0");
    expect(parseRate("99999999999999999/hr")).toContain("too large");
  });

  test("what formatRate shows can be typed back", () => {
    const rates: Rate[] = [
      { type: "hourly", cents: 8550 },
      { type: "flat", cents: 123456 },
      { type: "hourly", cents: 5 },
    ];
    for (const rate of rates) expect(parseRate(formatRate(rate))).toEqual(rate);
  });
});

test("formatMoney and formatRate", () => {
  expect(formatMoney(0)).toBe("$0.00");
  expect(formatMoney(5)).toBe("$0.05");
  expect(formatMoney(123456789)).toBe("$1,234,567.89");
  expect(formatRate({ type: "hourly", cents: 8500 })).toBe("$85.00/hr");
  expect(formatRate({ type: "flat", cents: 150000 })).toBe("$1,500.00 flat");
});

describe("amountCents", () => {
  test("hourly is the exact time at the rate, to the nearest cent", () => {
    const rate: Rate = { type: "hourly", cents: 8500 };
    expect(amountCents(rate, 0)).toBe(0);
    expect(amountCents(rate, 1.5 * HOUR)).toBe(12750);
    expect(amountCents(rate, 100_000)).toBe(236); // $2.3611…
    expect(amountCents({ type: "hourly", cents: 100 }, 18_000)).toBe(1); // half a cent rounds up
  });

  test("hourly bills the time rounded to the nearest second, as it's shown", () => {
    const rate: Rate = { type: "hourly", cents: 8500 };
    expect(amountCents(rate, 5_440_000)).toBe(12844); // 1:30:40
    expect(amountCents(rate, 5_440_499)).toBe(12844); // also shown as 1:30:40
    expect(amountCents(rate, 5_440_500)).toBe(12847); // shown as 1:30:41
    expect(amountCents(rate, 499)).toBe(0);
    expect(amountCents(rate, 500)).toBe(2); // shown as 0:00:01
  });

  test("flat doesn't depend on the time", () => {
    const rate: Rate = { type: "flat", cents: 50000 };
    expect(amountCents(rate, 0)).toBe(50000);
    expect(amountCents(rate, 100 * HOUR)).toBe(50000);
  });
});
