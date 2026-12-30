// `tt doctor` and `tt bench`, as lines of text, so the CLI (src/index.ts) and
// the web app (src/web/api.ts) show the same thing.

import os from "node:os";
import path from "node:path";
import pkg from "../package.json" with { type: "json" };
import { summarize } from "./cli";
import { configFile, dataLocation, readConfig } from "./config";
import { formatTime } from "./time";

export const VERSION = pkg.version;
export const versionLine = () =>
  `tt ${pkg.version} (bun ${Bun.version}, ${process.platform}-${process.arch})`;

/** `tt doctor`: name and value pairs. */
export function doctorRows(): [string, string][] {
  const configStatus = safe(() =>
    readConfig()
      ? configFile()
      : `${configFile()} (not set up yet: run "tt setup")`,
  );
  const dataFile = safe(() => {
    const location = dataLocation();
    if (!location) return "not set up yet";
    return (
      path.join(location.dir, location.file) +
      (process.env.TT_DATA_DIR ? " (from TT_DATA_DIR)" : "")
    );
  });
  const now = new Date();
  const utcOffset = now.toTimeString().replace(/^\S+ /, ""); // "GMT-0800 (Pacific Standard Time)"
  const env = process.env;
  const shellHint =
    process.platform === "win32"
      ? env.PSModulePath && !env.PROMPT
        ? "PowerShell (likely)"
        : env.PROMPT
          ? "cmd.exe (likely)"
          : "unknown"
      : ((env.FISH_VERSION ? "fish" : undefined) ??
        parentProcessName() ??
        env.SHELL ??
        "unknown");
  return [
    ["tt version", pkg.version],
    ["bun", `${Bun.version} (${Bun.revision.slice(0, 8)})`],
    ["os", `${process.platform} ${os.release()} ${process.arch}`],
    ["os version", safe(() => os.version())],
    ["executable", process.execPath],
    ["shell", shellHint],
    ["TERM", env.TERM ?? "(unset)"],
    ["TERM_PROGRAM", env.TERM_PROGRAM ?? "(unset)"],
    [
      "Windows Terminal",
      process.platform === "win32"
        ? env.WT_SESSION
          ? "yes"
          : "no (conhost?)"
        : "n/a",
    ],
    ["stdin TTY", String(!!process.stdin.isTTY)],
    ["stdout TTY", String(!!process.stdout.isTTY)],
    [
      "size",
      process.stdout.isTTY
        ? `${process.stdout.columns}x${process.stdout.rows}`
        : "n/a",
    ],
    [
      "locale",
      env.LC_ALL ||
        env.LC_CTYPE ||
        env.LANG ||
        Intl.DateTimeFormat().resolvedOptions().locale,
    ],
    ["time zone", Intl.DateTimeFormat().resolvedOptions().timeZone],
    ["local time", `${now.toDateString()} ${formatTime(now)} ${utcOffset}`],
    ["config file", configStatus],
    ["data file", dataFile],
    ["unicode test", "▶ ✔ ✖ ● ○ │ └ — é ü"],
  ];
}

/** The rows as aligned text, as `tt doctor` prints them. */
export function formatDoctor(rows: [string, string][]): string {
  const w = Math.max(...rows.map(([k]) => k.length));
  return rows.map(([k, v]) => `${k.padEnd(w)}  ${v}`).join("\n") + "\n";
}

/**
 * Whether this is the compiled `tt`. Its entry point is a virtual /$bunfs/...
 * (or B:\~BUN\...) file, never a source file. (Not import.meta.path: the
 * bundler bakes in the source path.)
 */
export const isCompiled = () => !/\.(ts|tsx|js|mjs|cjs)$/.test(Bun.main);

/** Arguments that run this same `tt`, compiled or from source. */
export function selfCommand(args: string[]): string[] {
  return isCompiled()
    ? [process.execPath, ...args]
    : [process.execPath, path.join(import.meta.dir, "index.ts"), ...args];
}

/**
 * `tt bench`: runs `argv` (a `tt prompt` command) `runs` times and reports the
 * timings. Throws if a run fails.
 */
export function bench(argv: string[], runs: number): string {
  // One warm-up run so the OS file cache is primed, like a real prompt.
  Bun.spawnSync(argv, { stdout: "ignore", stderr: "ignore" });
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
    samples.push(performance.now() - t0);
    if (r.exitCode !== 0)
      throw new Error(
        `bench run ${i + 1} failed (exit ${r.exitCode}): ${r.stderr.toString()}`,
      );
  }
  const s = summarize(samples);
  const f = (n: number) => `${n.toFixed(1)} ms`;
  return [
    `tt prompt startup over ${s.runs} runs (${argv.join(" ")})`,
    `  min    ${f(s.min)}`,
    `  median ${f(s.median)}`,
    `  p95    ${f(s.p95)}`,
    `  max    ${f(s.max)}`,
    s.median <= 50
      ? "  PASS: median <= 50 ms"
      : "  CHECK: median > 50 ms (target is <= 50 ms)",
    "",
  ].join("\n");
}

function parentProcessName(): string | undefined {
  const r = Bun.spawnSync(["ps", "-o", "comm=", "-p", String(process.ppid)], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const name = r.exitCode === 0 ? r.stdout.toString().trim() : "";
  return name ? name.replace(/^-/, "") : undefined;
}

function safe(fn: () => string): string {
  try {
    return fn();
  } catch (err) {
    return err instanceof Error ? `error: ${err.message}` : "n/a";
  }
}
