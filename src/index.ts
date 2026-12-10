#!/usr/bin/env bun
// TinyTime phase 1 spike. See PLAN.md "Phase 1: Test the risky parts".
//
// Only node:* builtins and ./cli are imported statically. @clack/prompts is
// loaded with a dynamic import inside the menu, so `tt prompt` never
// evaluates it.

import os from "node:os";
import path from "node:path";
import { HELP, formatElapsed, parseArgs, summarize, type Command } from "./cli";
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
    case "menu":
      return runMenu();
    case "error":
      process.stderr.write(`tt: ${cmd.message}\n`);
      process.exitCode = 2;
      return;
  }
}

function runPrompt() {
  // Stand-in for the real segment: a non-ASCII glyph checks prompt encoding,
  // the elapsed time checks the H:MM format.
  const sampleStart = Date.now() - 83 * 60_000;
  process.stdout.write(`▶ ABC-123 Fix login redirect ${formatElapsed(Date.now() - sampleStart)}`);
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

function localConfigDir(): string {
  const home = os.homedir();
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), "tinytime");
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "tinytime");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "tinytime");
}

function runDoctor() {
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
    ["local time", new Date().toString()],
    ["config dir", localConfigDir()],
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
  } catch {
    return "n/a";
  }
}

async function runMenu() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("tt: the menu needs an interactive terminal (stdin and stdout must be a TTY)\n");
    process.exitCode = 2;
    return;
  }

  const p = await import("@clack/prompts");
  const bail = (value: unknown): value is symbol => {
    if (!p.isCancel(value)) return false;
    p.cancel("Cancelled. Nothing was started.");
    process.exitCode = 130;
    return true;
  };

  p.intro(`tt ${pkg.version} — phase 1 menu test`);

  // Mirrors the real `tt start`: 5 recent tasks to clone, or a new name.
  const NEW = "__new__";
  const recent = [
    { name: "ABC-123 Fix login redirect", project: "Website" },
    { name: "ABC-130 Café menu ünïcödé check", project: "Website" },
    { name: "Weekly planning", project: "Admin" },
    { name: "Code review", project: "Platform" },
    { name: "Inbox", project: "Admin" },
  ];
  const choice = await p.select({
    message: "Start which task?",
    options: [
      ...recent.map((t, i) => ({ value: String(i), label: t.name, hint: t.project })),
      { value: NEW, label: "New task…" },
    ],
  });
  if (bail(choice)) return;

  let name: string;
  let defaultProject: string;
  if (choice === NEW) {
    const typed = await p.text({
      message: "Task name",
      placeholder: "ABC-124 Something",
      validate: (v) => (v && v.trim() ? undefined : "Name can't be empty"),
    });
    if (bail(typed)) return;
    name = typed.trim();
    defaultProject = recent[0]!.project;
  } else {
    const t = recent[Number(choice)]!;
    name = t.name;
    defaultProject = t.project;
  }

  const projects = [...new Set(recent.map((t) => t.project))];
  const project = await p.select({
    message: "Project",
    initialValue: defaultProject,
    options: projects.map((pr) => ({ value: pr, label: pr })),
  });
  if (bail(project)) return;

  const ok = await p.confirm({ message: `Start "${name}" in ${project}?`, initialValue: true });
  if (bail(ok)) return;
  if (!ok) {
    p.outro("Not started.");
    return;
  }

  const s = p.spinner();
  s.start("Starting timer");
  await Bun.sleep(600);
  s.stop("Timer started (not really — this is the phase 1 spike)");

  p.outro(`▶ ${name} · ${project} · ${formatElapsed(0)}`);
}
