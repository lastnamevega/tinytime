// Argument routing. Kept free of heavy imports so the
// `prompt` path (called on every shell prompt redraw) stays fast.

export type TrackingCommand =
  "start" | "pause" | "resume" | "stop" | "status" | "edit";

export interface ReportOptions {
  /** Dates as typed. src/report.ts checks them. */
  from?: string;
  to?: string;
  /** Add tasks with the same name and project together. */
  combined?: boolean;
}

/** When the change happened, if not now. As typed; src/commands.ts checks them. */
export interface TrackOptions {
  at?: string;
  ago?: string;
}

export interface EditOptions {
  /** Edit several tasks at once. */
  bulk?: boolean;
}

/** Given values are used without asking. */
export interface SetupOptions {
  folder?: string;
  name?: string;
}

export const SHELLS = ["fish", "bash", "powershell"] as const;
export type Shell = (typeof SHELLS)[number];

export type Command =
  | {
      kind: "track";
      command: TrackingCommand;
      options: TrackOptions & EditOptions;
    }
  | { kind: "report"; options: ReportOptions }
  | { kind: "setup"; options: SetupOptions }
  | { kind: "init"; shell: Shell }
  | { kind: "prompt" }
  | { kind: "doctor" }
  | { kind: "bench"; runs: number }
  /** No port: $PORT, or DEFAULT_WEB_PORT. */
  | { kind: "web"; port?: number }
  | { kind: "version" }
  | { kind: "help" }
  | { kind: "error"; message: string };

export const DEFAULT_BENCH_RUNS = 30;
export const DEFAULT_WEB_PORT = 4321;

export function parseArgs(argv: string[]): Command {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "start":
    case "pause":
    case "resume":
    case "stop":
    case "status":
    case "edit":
      return parseTrackArgs(cmd, rest);
    case "report":
      return parseReportArgs(rest);
    case "setup":
      return parseSetupArgs(rest);
    case "init": {
      const shell = rest[0] === "pwsh" ? "powershell" : rest[0];
      if (rest.length !== 1 || !SHELLS.includes(shell as Shell)) {
        return {
          kind: "error",
          message: `init: name a shell: tt init ${SHELLS.join(", tt init ")}`,
        };
      }
      return { kind: "init", shell: shell as Shell };
    }
    case "prompt":
      return { kind: "prompt" };
    case "doctor":
      return { kind: "doctor" };
    case "bench": {
      if (rest[0] === undefined)
        return { kind: "bench", runs: DEFAULT_BENCH_RUNS };
      const runs = Number(rest[0]);
      if (!Number.isInteger(runs) || runs < 1 || runs > 1000) {
        return {
          kind: "error",
          message: `bench: runs must be an integer from 1 to 1000, got "${rest[0]}"`,
        };
      }
      return { kind: "bench", runs };
    }
    case "web":
      return parseWebArgs(rest);
    case "-v":
    case "--version":
    case "version":
      return { kind: "version" };
    case undefined:
    case "-h":
    case "--help":
    case "help":
      return { kind: "help" };
    default:
      return {
        kind: "error",
        message: `unknown command "${cmd}". Run "tt --help".`,
      };
  }
}

/**
 * start, pause, resume and stop accept "--at TIME" or "--ago DURATION". The
 * value runs up to the next option, so `--at 9:15 AM` works without quotes.
 * Anything else is rejected rather than ignored: `tt start Some name` would
 * look like it worked. edit accepts only "--bulk", and status nothing.
 */
function parseTrackArgs(cmd: TrackingCommand, args: string[]): Command {
  const error = (message: string): Command => ({
    kind: "error",
    message: `${cmd}: ${message}`,
  });
  const timed = cmd !== "status" && cmd !== "edit";
  const options: TrackOptions & EditOptions = {};
  for (let i = 0; i < args.length; i++) {
    if (cmd === "edit" && args[i] === "--bulk") {
      options.bulk = true;
      continue;
    }
    const match = timed ? /^--(at|ago)(?:=(.*))?$/.exec(args[i]!) : null;
    if (!match) return error(`unexpected argument "${args[i]}"`);
    const name = match[1] as "at" | "ago";
    let value = match[2];
    if (value === undefined) {
      const parts: string[] = [];
      while (i + 1 < args.length && !args[i + 1]!.startsWith("--"))
        parts.push(args[++i]!);
      value = parts.join(" ");
    }
    const example = name === "at" ? "--at 9:15 AM" : "--ago 20m";
    if (!value.trim())
      return error(
        `--${name} needs a ${name === "at" ? "time" : "duration"}, such as ${example}`,
      );
    if (options.at !== undefined || options.ago !== undefined)
      return error("give --at or --ago only once");
    options[name] = value;
  }
  return { kind: "track", command: cmd, options };
}

/** Accepts "--folder PATH" and "--name NAME", with or without "=". */
function parseSetupArgs(args: string[]): Command {
  const error = (message: string): Command => ({
    kind: "error",
    message: `setup: ${message}`,
  });
  const options: SetupOptions = {};
  for (let i = 0; i < args.length; i++) {
    const match = /^--(folder|name)(?:=(.*))?$/.exec(args[i]!);
    if (!match) return error(`unexpected argument "${args[i]}"`);
    const name = match[1] as "folder" | "name";
    const value = match[2] ?? args[++i];
    if (!value?.trim() || value.startsWith("--"))
      return error(`--${name} needs a value`);
    if (options[name] !== undefined) return error(`--${name} was given twice`);
    options[name] = value;
  }
  return { kind: "setup", options };
}

/** Accepts "--from DATE" and "--from=DATE", the same for --to, and --combined. */
function parseReportArgs(args: string[]): Command {
  const error = (message: string): Command => ({
    kind: "error",
    message: `report: ${message}`,
  });
  const options: ReportOptions = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--combined") {
      options.combined = true;
      continue;
    }
    const match = /^--(from|to)(?:=(.*))?$/.exec(args[i]!);
    if (!match) return error(`unexpected argument "${args[i]}"`);
    const name = match[1] as "from" | "to";
    const value = match[2] ?? args[++i];
    if (!value?.trim() || value.startsWith("--"))
      return error(`--${name} needs a date, such as --${name} 2026-12-31`);
    if (options[name] !== undefined) return error(`--${name} was given twice`);
    options[name] = value;
  }
  return { kind: "report", options };
}

/** Accepts "--port N" and "--port=N". 0 picks a free port. */
function parseWebArgs(args: string[]): Command {
  const error = (message: string): Command => ({
    kind: "error",
    message: `web: ${message}`,
  });
  let port: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const match = /^--port(?:=(.*))?$/.exec(args[i]!);
    if (!match) return error(`unexpected argument "${args[i]}"`);
    if (port !== undefined) return error("--port was given twice");
    const value = match[1] ?? args[++i] ?? "";
    const parsed = parsePort(value);
    if (parsed === undefined)
      return error(`--port must be a number from 0 to 65535, got "${value}"`);
    port = parsed;
  }
  return port === undefined ? { kind: "web" } : { kind: "web", port };
}

/** A port number as typed, or undefined if it isn't one. */
export function parsePort(value: string): number | undefined {
  if (!/^\d{1,5}$/.test(value.trim())) return undefined;
  const port = Number(value);
  return port <= 65535 ? port : undefined;
}

export const HELP = `tt — TinyTime

Usage:
  tt start                   Start a new task, with an optional billable rate, or clone a recent one
  tt pause                   Stop the clock; the task stays in progress
  tt resume                  Continue a paused task
  tt stop                    Stop the clock and mark the task done
      --at TIME              Any of these four, as of a time today (9:15 AM, 2pm,
                             14:30) or on another day ("2026-12-10 9:15 AM")
      --ago DURATION         Any of these four, as of 20m, 1h, 1h30m or 1:30 ago
  tt status                  Show the current task, its elapsed time and billable amount
  tt edit                    Fix a task's name, project, rate, status or times, or delete it
      --bulk                 Change (all but the times) or delete 2 or more tasks at once
  tt report                  Show time and billable amounts per task and project. Asks for the dates, unless given:
      --from YYYY-MM-DD      First day (if left out: the first entry)
      --to YYYY-MM-DD        Last day, included (if left out: today)
      --combined             Add tasks with the same name and project together

  tt setup                   Choose the synced data folder and this computer's name
      --folder PATH          Use this folder without asking
      --name NAME            Use this name without asking
  tt prompt                  Print the running task and its time, for a shell prompt.
                             Run by hand, it also says why when there is nothing to show
  tt init SHELL              Print the prompt setup for fish, bash or powershell
  tt web                     Serve the web app on this computer, until stopped with Ctrl+C
      --port N               Use port N (default $PORT, or ${DEFAULT_WEB_PORT}; 0 picks a free one)
  tt doctor                  Print OS, shell, terminal and path diagnostics
  tt bench [runs]            Time "tt prompt" startup over N runs (default ${DEFAULT_BENCH_RUNS})
  tt version, --version, -v  Print the version
  tt help, --help, -h        Print this help
`;

/**
 * Milliseconds rounded to the nearest second. Every duration is rounded with
 * this, so the time shown and the time billed are always the same number.
 */
export const roundToSecond = (ms: number) => Math.round(ms / 1000) * 1000;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Formats milliseconds as H:MM:SS, as everything but `tt prompt` shows them. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, roundToSecond(ms) / 1000);
  return `${formatElapsedMinutes(ms)}:${pad2(seconds % 60)}`;
}

/**
 * Formats milliseconds as H:MM, for `tt prompt`, which shows no amounts and
 * only updates on a redraw. The seconds are left off, not rounded into the minutes.
 */
export function formatElapsedMinutes(ms: number): string {
  const minutes = Math.floor(Math.max(0, roundToSecond(ms) / 1000) / 60);
  return `${Math.floor(minutes / 60)}:${pad2(minutes % 60)}`;
}

export interface BenchStats {
  runs: number;
  min: number;
  median: number;
  p95: number;
  max: number;
}

export function summarize(samples: number[]): BenchStats {
  if (samples.length === 0) throw new Error("no samples");
  const s = [...samples].sort((a, b) => a - b);
  const at = (q: number) =>
    s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  return {
    runs: s.length,
    min: s[0]!,
    median,
    p95: at(0.95),
    max: s[s.length - 1]!,
  };
}
