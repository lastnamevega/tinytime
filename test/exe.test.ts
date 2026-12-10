// End-to-end tests that run `tt` as a separate process.
// By default they run the source with Bun. Set TT_BIN to test a compiled
// executable instead, e.g. `TT_BIN=./dist/tt bun test`.
// The PTY menu tests need Bun.Terminal, which is POSIX-only, so they are
// skipped on Windows; the manual test plan (TESTING.md) covers Windows menus.

import { describe, expect, test } from "bun:test";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const TT: string[] = process.env.TT_BIN
  ? [path.resolve(process.env.TT_BIN)]
  : [process.execPath, path.join(ROOT, "src/index.ts")];

function run(args: string[]) {
  const r = Bun.spawnSync([...TT, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

describe("non-interactive commands", () => {
  test("--version", () => {
    const r = run(["--version"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^tt \d+\.\d+\.\d+ \(bun /);
  });

  test("prompt prints one line without a trailing newline", () => {
    const r = run(["prompt"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("▶ ABC-123 Fix login redirect 1:23");
    expect(r.err).toBe("");
  });

  test("unknown command exits 2 with a message on stderr", () => {
    const r = run(["frobnicate"]);
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain('unknown command "frobnicate"');
  });

  test("menu refuses to run without a TTY instead of hanging", () => {
    const r = run([]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("interactive terminal");
  });

  test("doctor prints diagnostics", () => {
    const r = run(["doctor"]);
    expect(r.code).toBe(0);
    for (const k of ["bun", "os", "shell", "config dir", "time zone"]) expect(r.out).toContain(k);
  });

  test("bench runs and reports a median", () => {
    const r = run(["bench", "3"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/median\s+[\d.]+ ms/);
  }, 30_000);
});

const KEY = { down: "\x1b[B", up: "\x1b[A", enter: "\r", ctrlC: "\x03", left: "\x1b[D" };
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");

/** Drives the menu in a pseudo-terminal, waiting for each expected text before sending keys. */
async function drive(steps: { waitFor: string; send: string }[], args: string[] = []) {
  let screen = "";
  const proc = Bun.spawn([...TT, ...args], {
    terminal: { cols: 100, rows: 30, data: (_t, d) => void (screen += new TextDecoder().decode(d)) },
  });
  const waitFor = async (text: string) => {
    const deadline = Date.now() + 10_000;
    while (!strip(screen).includes(text)) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for "${text}". Screen:\n${strip(screen)}`);
      await Bun.sleep(20);
    }
  };
  let cursor = 0;
  for (const step of steps) {
    await waitFor(step.waitFor);
    cursor = strip(screen).length;
    proc.terminal!.write(step.send);
  }
  const code = await proc.exited;
  proc.terminal!.close();
  return { code, screen: strip(screen), after: strip(screen).slice(cursor) };
}

describe.skipIf(process.platform === "win32")("interactive menu (PTY)", () => {
  test("clone a recent task: arrow keys + Enter through select, select, confirm", async () => {
    const r = await drive([
      { waitFor: "Start which task?", send: KEY.down }, // move to 2nd task (unicode name)
      { waitFor: "Start which task?", send: KEY.enter },
      { waitFor: "Project", send: KEY.enter }, // keep preselected project
      { waitFor: "Start \"ABC-130", send: KEY.enter }, // confirm defaults to Yes
    ]);
    expect(r.code).toBe(0);
    expect(r.screen).toContain("ABC-130 Café menu ünïcödé check · Website");
  }, 20_000);

  test("new task: typed name, validation of empty input", async () => {
    const r = await drive([
      { waitFor: "Start which task?", send: KEY.up }, // wraps to "New task…"
      { waitFor: "New task", send: KEY.enter },
      { waitFor: "Task name", send: KEY.enter }, // empty -> validation error
      { waitFor: "Name can't be empty", send: "Écrire tests" },
      { waitFor: "Écrire tests", send: KEY.enter },
      { waitFor: "Project", send: KEY.down + KEY.enter },
      { waitFor: "Start \"Écrire tests\"", send: KEY.enter },
    ]);
    expect(r.code).toBe(0);
    expect(r.screen).toMatch(/Écrire tests · (Admin|Platform)/);
  }, 20_000);

  test("answering No to confirm starts nothing", async () => {
    const r = await drive([
      { waitFor: "Start which task?", send: KEY.enter },
      { waitFor: "Project", send: KEY.enter },
      { waitFor: "Start \"", send: KEY.left + KEY.enter }, // left/right toggles Yes/No
    ]);
    expect(r.code).toBe(0);
    expect(r.after).toContain("Not started.");
  }, 20_000);

  test("Ctrl+C cancels cleanly with exit code 130", async () => {
    const r = await drive([{ waitFor: "Start which task?", send: KEY.ctrlC }]);
    expect(r.code).toBe(130);
    expect(r.after).toContain("Cancelled. Nothing was started.");
  }, 20_000);
});
