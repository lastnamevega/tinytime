// Argument routing. Kept free of heavy imports so the
// `prompt` path (called on every shell prompt redraw) stays fast.

export type TrackingCommand = "start" | "pause" | "resume" | "stop" | "status" | "edit";

export interface ReportOptions {
  /** Dates as typed. src/report.ts checks them. */
  from?: string;
  to?: string;
  /** Add tasks with the same name and project together. */
  combined?: boolean;
}

export type Command =
  | { kind: "track"; command: TrackingCommand }
  | { kind: "report"; options: ReportOptions }
  | { kind: "prompt" }
  | { kind: "doctor" }
  | { kind: "bench"; runs: number }
  | { kind: "version" }
  | { kind: "help" }
  | { kind: "error"; message: string };

export const DEFAULT_BENCH_RUNS = 30;

export function parseArgs(argv: string[]): Command {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "start":
    case "pause":
    case "resume":
    case "stop":
    case "status":
    case "edit":
      // Reject rather than ignore: `tt start Some name` would look like it worked.
      if (rest.length) return { kind: "error", message: `${cmd}: unexpected argument "${rest[0]}"` };
      return { kind: "track", command: cmd };
    case "report":
      return parseReportArgs(rest);
    case "prompt":
      return { kind: "prompt" };
    case "doctor":
      return { kind: "doctor" };
    case "bench": {
      if (rest[0] === undefined) return { kind: "bench", runs: DEFAULT_BENCH_RUNS };
      const runs = Number(rest[0]);
      if (!Number.isInteger(runs) || runs < 1 || runs > 1000) {
        return { kind: "error", message: `bench: runs must be an integer from 1 to 1000, got "${rest[0]}"` };
      }
      return { kind: "bench", runs };
    }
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
      return { kind: "error", message: `unknown command "${cmd}". Run "tt --help".` };
  }
}

/** Accepts "--from DATE" and "--from=DATE", the same for --to, and --combined. */
function parseReportArgs(args: string[]): Command {
  const error = (message: string): Command => ({ kind: "error", message: `report: ${message}` });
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
    if (!value?.trim() || value.startsWith("--")) return error(`--${name} needs a date, such as --${name} 2026-12-31`);
    if (options[name] !== undefined) return error(`--${name} was given twice`);
    options[name] = value;
  }
  return { kind: "report", options };
}

export const HELP = `tt — TinyTime

Usage:
  tt start                   Start a new task, or clone a recent one
  tt pause                   Stop the clock; the task stays in progress
  tt resume                  Continue a paused task
  tt stop                    Stop the clock and mark the task done
  tt status                  Show the current task and its elapsed time
  tt edit                    Fix a task's name, project, status or times, or delete it
  tt report                  Show time per task and project. Asks for the dates, unless given:
      --from YYYY-MM-DD      First day (if left out: the first entry)
      --to YYYY-MM-DD        Last day, included (if left out: today)
      --combined             Add tasks with the same name and project together

  tt prompt                  Print a sample prompt segment (not connected to your tasks yet)
  tt doctor                  Print OS, shell, terminal and path diagnostics
  tt bench [runs]            Time "tt prompt" startup over N runs (default ${DEFAULT_BENCH_RUNS})
  tt version, --version, -v  Print the version
  tt help, --help, -h        Print this help
`;

/** Formats milliseconds as H:MM (the format the real prompt will use). */
export function formatElapsed(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${h}:${String(m).padStart(2, "0")}`;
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
  const at = (q: number) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  return { runs: s.length, min: s[0]!, median, p95: at(0.95), max: s[s.length - 1]! };
}
