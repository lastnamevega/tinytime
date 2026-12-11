#!/usr/bin/env bun
// TinyTime entry point. See PLAN.md.
//
// Only node:* builtins and ./cli are imported statically. The tracking
// commands and @clack/prompts are loaded with dynamic imports, so `tt prompt`
// never evaluates them.

import os from "node:os";
import path from "node:path";
import { HELP, parseArgs, summarize, type Command } from "./cli";
import pkg from "../package.json" with { type: "json" };

// No top-level await: `--bytecode` builds are CommonJS.
main(parseArgs(process.argv.slice(2))).catch((err) => {
  process.stderr.write(`tt: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});

async function main(cmd: Command) {
  switch (cmd.kind) {
    case "prompt":
      return runPrompt();
    case "version":
      return void process.stdout.write(`tt ${pkg.version} (bun ${Bun.version}, ${process.platform}-${process.arch})\n`);
    case "help":
      return void process.stdout.write(HELP);
    case "doctor":
      return runDoctor();
    case "bench":
      return runBench(cmd.runs);
    case "track":
      return (await import("./commands")).runTracking(cmd.command, cmd.options);
    case "report":
      return (await import("./commands")).runReport(cmd.options);
    case "setup":
      return (await import("./commands")).runSetupCommand(cmd.options);
    case "init":
      return void process.stdout.write((await import("./shells")).INIT[cmd.shell]);
    case "error":
      process.stderr.write(`tt: ${cmd.message}\n`);
      process.exitCode = 2;
      return;
  }
}

/** Never fails loudly: an error message would end up in every prompt. */
/**
 * When a shell prompt runs this, stdout is captured, not a terminal. Only
 * someone running `tt prompt` by hand gets an explanation, on stderr, when
 * there's nothing to show; a prompt never does.
 */
async function runPrompt() {
  const { promptSegment, promptHint } = await import("./prompt");
  const byHand = !!process.stdout.isTTY;
  try {
    const { text, empty } = await promptSegment();
    process.stdout.write(text);
    if (empty && byHand) process.stderr.write(promptHint(empty));
  } catch (err) {
    process.stdout.write("tt?"); // Something's wrong; `tt status` shows what.
    if (byHand) process.stderr.write("\n" + promptHint(err instanceof Error ? err : new Error(String(err))));
  }
}

/** Arguments that re-run this same program, compiled or `bun src/index.ts`. */
function selfCommand(args: string[]): string[] {
  const script = process.argv[1] ?? "";
  // Compiled: argv[1] is a virtual /$bunfs/... (or B:\~BUN\...) path, never a source file.
  const compiled = !/\.(ts|tsx|js|mjs|cjs)$/.test(script);
  return compiled ? [process.execPath, ...args] : [process.execPath, script, ...args];
}

function runBench(runs: number) {
  const argv = selfCommand(["prompt"]);
  // One warm-up run so the OS file cache is primed, like a real prompt.
  Bun.spawnSync(argv, { stdout: "ignore", stderr: "ignore" });
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
    samples.push(performance.now() - t0);
    if (r.exitCode !== 0) {
      process.stderr.write(`tt: bench run ${i + 1} failed (exit ${r.exitCode}): ${r.stderr.toString()}\n`);
      process.exitCode = 1;
      return;
    }
  }
  const s = summarize(samples);
  const f = (n: number) => `${n.toFixed(1)} ms`;
  process.stdout.write(
    [
      `tt prompt startup over ${s.runs} runs (${argv.join(" ")})`,
      `  min    ${f(s.min)}`,
      `  median ${f(s.median)}`,
      `  p95    ${f(s.p95)}`,
      `  max    ${f(s.max)}`,
      s.median <= 50 ? "  PASS: median <= 50 ms" : "  CHECK: median > 50 ms (target is <= 50 ms)",
      "",
    ].join("\n"),
  );
}

async function runDoctor() {
  const { configFile, dataLocation, readConfig } = await import("./config");
  const { formatTime } = await import("./time");
  const configStatus = safe(() => (readConfig() ? configFile() : `${configFile()} (not set up yet: run "tt setup")`));
  const dataFile = safe(() => {
    const location = dataLocation();
    if (!location) return "not set up yet";
    return path.join(location.dir, location.file) + (process.env.TT_DATA_DIR ? " (from TT_DATA_DIR)" : "");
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
      : (env.FISH_VERSION ? "fish" : undefined) ?? parentProcessName() ?? env.SHELL ?? "unknown";
  const rows: [string, string][] = [
    ["tt version", pkg.version],
    ["bun", `${Bun.version} (${Bun.revision.slice(0, 8)})`],
    ["os", `${process.platform} ${os.release()} ${process.arch}`],
    ["os version", safe(() => os.version())],
    ["executable", process.execPath],
    ["shell", shellHint],
    ["TERM", env.TERM ?? "(unset)"],
    ["TERM_PROGRAM", env.TERM_PROGRAM ?? "(unset)"],
    ["Windows Terminal", process.platform === "win32" ? (env.WT_SESSION ? "yes" : "no (conhost?)") : "n/a"],
    ["stdin TTY", String(!!process.stdin.isTTY)],
    ["stdout TTY", String(!!process.stdout.isTTY)],
    ["size", process.stdout.isTTY ? `${process.stdout.columns}x${process.stdout.rows}` : "n/a"],
    ["locale", env.LC_ALL || env.LC_CTYPE || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale],
    ["time zone", Intl.DateTimeFormat().resolvedOptions().timeZone],
    ["local time", `${now.toDateString()} ${formatTime(now)} ${utcOffset}`],
    ["config file", configStatus],
    ["data file", dataFile],
    ["unicode test", "▶ ✔ ✖ ● ○ │ └ — é ü"],
  ];
  const w = Math.max(...rows.map(([k]) => k.length));
  process.stdout.write(rows.map(([k, v]) => `${k.padEnd(w)}  ${v}`).join("\n") + "\n");
}

function parentProcessName(): string | undefined {
  const r = Bun.spawnSync(["ps", "-o", "comm=", "-p", String(process.ppid)], { stdout: "pipe", stderr: "ignore" });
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
