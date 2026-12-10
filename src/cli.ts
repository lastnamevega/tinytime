// Phase 1 spike: argument routing. Kept free of heavy imports so the
// `prompt` path (called on every shell prompt redraw) stays fast.

export type Command =
  | { kind: "menu" }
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
    case undefined:
    case "menu":
      return { kind: "menu" };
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
    case "-h":
    case "--help":
    case "help":
      return { kind: "help" };
    default:
      return { kind: "error", message: `unknown command "${cmd}". Run "tt --help".` };
  }
}

export const HELP = `tt — TinyTime (phase 1 spike)

Usage:
  tt               Open the interactive test menu
  tt menu          Same as above
  tt prompt        Print a sample prompt segment (startup-time test)
  tt doctor        Print OS, shell, terminal and path diagnostics
  tt bench [runs]  Time "tt prompt" startup over N runs (default ${DEFAULT_BENCH_RUNS})
  tt --version     Print the version
  tt --help        Print this help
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
