#!/usr/bin/env bun
// TinyTime entry point. See PLAN.md.
//
// Only node:* builtins and ./cli are imported statically. The tracking
// commands and @clack/prompts are loaded with dynamic imports, so `tt prompt`
// never evaluates them.

import { HELP, parseArgs, type Command } from "./cli";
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

async function runBench(runs: number) {
  const { bench } = await import("./diagnostics");
  try {
    process.stdout.write(bench(selfCommand(["prompt"]), runs));
  } catch (err) {
    process.stderr.write(`tt: ${(err as Error).message}\n`);
    process.exitCode = 1;
  }
}

async function runDoctor() {
  const { doctorRows, formatDoctor } = await import("./diagnostics");
  process.stdout.write(formatDoctor(doctorRows()));
}
