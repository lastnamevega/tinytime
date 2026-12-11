// `tt prompt`: the running task and its time, for a shell prompt.
//
// It runs on every prompt redraw, so it reads the data files directly and
// imports nothing heavy. Parsing and merging several years of data takes
// about 10 ms, so there's no cache (PLAN.md, Phase 6).

import { formatElapsed } from "./cli";
import { dataLocation } from "./config";
import { loadTasks } from "./store";
import { elapsedMs, runningTasks } from "./tasks";

/** Longer names are cut, so the prompt stays usable. */
export const MAX_PROMPT_NAME = 40;

/**
 * "▶ <name> <H:MM>" for the running task, counting all its sessions, like
 * `tt status`. Empty if nothing is running or tt isn't set up. If syncing
 * shows several running timers, "+1" (and so on) says how many others.
 */
export async function promptSegment(now = new Date()): Promise<string> {
  const location = dataLocation();
  if (!location) return "";
  const running = runningTasks((await loadTasks(location.dir)).tasks);
  const task = running[0];
  if (!task) return "";
  const others = running.length > 1 ? ` +${running.length - 1}` : "";
  return `▶ ${shorten(task.name, MAX_PROMPT_NAME)} ${formatElapsed(elapsedMs(task, now))}${others}`;
}

/** Cuts text to `max` characters (code points, so emoji aren't split), ending in "…". */
export function shorten(text: string, max: number): string {
  const chars = Array.from(text.trim().replace(/\s+/g, " "));
  return chars.length <= max ? chars.join("") : chars.slice(0, max - 1).join("").trimEnd() + "…";
}
