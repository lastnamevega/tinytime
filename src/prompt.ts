// `tt prompt`: the running task and its time, for a shell prompt.
//
// It runs on every prompt redraw, so it reads the data files directly and
// imports nothing heavy. Parsing and merging several years of data takes
// about 10 ms, so there's no cache (PLAN.md, Phase 6).

import { formatElapsedMinutes } from "./cli";
import { dataLocation } from "./config";
import { loadTasks } from "./store";
import { elapsedMs, runningTasks } from "./tasks";

/** Longer names are cut, so the prompt stays usable. */
export const MAX_PROMPT_NAME = 40;

/** Why the segment is empty. */
export type EmptyReason = "not-set-up" | "not-running";

/**
 * "▶ <name> <H:MM>" for the running task, counting all its sessions, like
 * `tt status`. Empty if nothing is running or tt isn't set up, and then
 * `empty` says which. If syncing shows several running timers, "+1" (and so
 * on) says how many others.
 */
export async function promptSegment(
  now = new Date(),
): Promise<{ text: string; empty?: EmptyReason }> {
  const location = dataLocation();
  if (!location) return { text: "", empty: "not-set-up" };
  const running = runningTasks((await loadTasks(location.dir)).tasks);
  const task = running[0];
  if (!task) return { text: "", empty: "not-running" };
  const others = running.length > 1 ? ` +${running.length - 1}` : "";
  return {
    text: `▶ ${shorten(task.name, MAX_PROMPT_NAME)} ${formatElapsedMinutes(elapsedMs(task, now))}${others}`,
  };
}

/**
 * What to tell someone who runs `tt prompt` by hand and sees nothing (or
 * "tt?"). Never shown when a shell prompt runs it.
 */
export function promptHint(empty: EmptyReason | Error): string {
  const purpose =
    '"tt prompt" is meant for your shell prompt; "tt init" shows how to add it.';
  if (empty instanceof Error) {
    return `tt prompt: a shell prompt would show "tt?" because of this error: ${empty.message}\n`;
  }
  if (empty === "not-set-up") {
    return `tt prompt: nothing to show yet, because tt isn't set up. Run "tt setup" to choose the synced folder and name this computer.\n(${purpose})\n`;
  }
  return `tt prompt: nothing to show, because no timer is running. Start one with "tt start" or "tt resume".\n(${purpose})\n`;
}

/** Cuts text to `max` characters (code points, so emoji aren't split), ending in "…". */
export function shorten(text: string, max: number): string {
  const chars = Array.from(text.trim().replace(/\s+/g, " "));
  return chars.length <= max
    ? chars.join("")
    : chars
        .slice(0, max - 1)
        .join("")
        .trimEnd() + "…";
}
