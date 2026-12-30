// Billable rates and amounts, in US dollars. Money is kept in whole cents, so
// amounts add up exactly. Pure and small: `tt prompt` loads this.

import { roundToSecond } from "./cli";

export interface Rate {
  type: "hourly" | "flat";
  cents: number;
}

export const RATE_HINT = "such as 85/hr or 500 flat";

export function isRate(v: any): v is Rate {
  return (
    (v?.type === "hourly" || v?.type === "flat") &&
    Number.isSafeInteger(v.cents) &&
    v.cents > 0
  );
}

/**
 * Parses a rate typed as "85/hr", "$85.50 per hour", "85 hourly", or "500 flat"
 * (formatRate's output is accepted too). Returns an error message instead if
 * it can't.
 */
export function parseRate(input: string): Rate | string {
  const text = input.trim().toLowerCase();
  const match =
    /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(\/\s*h(?:r|our)?|per\s+hour|hourly|flat)?$/.exec(
      text,
    );
  if (!match) return `"${input.trim()}" isn't a rate. Use one ${RATE_HINT}`;
  if (!match[3])
    return `"${input.trim()}" needs to say /hr or flat, ${RATE_HINT}`;
  const cents = Number(
    match[1]!.replaceAll(",", "") + (match[2] ?? "").padEnd(2, "0"),
  );
  const rate: Rate = { type: match[3] === "flat" ? "flat" : "hourly", cents };
  if (cents === 0)
    return "A rate must be more than $0. For no rate, leave it empty";
  return isRate(rate) ? rate : `"${input.trim()}" is too large`;
}

/** Cents as "$1,234.50". */
export const formatMoney = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** A rate as "$85.00/hr" or "$500.00 flat", which parseRate accepts. */
export const formatRate = (rate: Rate) =>
  `${formatMoney(rate.cents)}${rate.type === "flat" ? " flat" : "/hr"}`;

/**
 * What `ms` of work is worth, to the nearest cent. Hourly rates bill the
 * duration rounded to the nearest second, the same time formatElapsed shows,
 * so a shown time and its amount always agree. A flat rate doesn't depend on the time.
 */
export const amountCents = (rate: Rate, ms: number) =>
  rate.type === "flat"
    ? rate.cents
    : Math.round(((roundToSecond(ms) / 1000) * rate.cents) / 3600);
