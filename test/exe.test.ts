// End-to-end tests that run `tt` as a separate process.
// By default they run the source with Bun. Set TT_BIN to test a compiled
// executable instead, e.g. `TT_BIN=./dist/tt bun test`.
// The PTY menu tests need Bun.Terminal, which is POSIX-only, so they are
// skipped on Windows; the manual test plan (TESTING.md) covers Windows menus.

import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTasks } from "../src/store";
import type { Task } from "../src/tasks";
import { formatDateTime } from "../src/time";

const ROOT = path.resolve(import.meta.dir, "..");
const TT: string[] = process.env.TT_BIN
  ? [path.resolve(process.env.TT_BIN)]
  : [process.execPath, path.join(ROOT, "src/index.ts")];

// The first run of a newly built executable can take seconds on Windows,
// while Defender scans it. Pay that here, not in whichever test runs first.
beforeAll(() => void Bun.spawnSync([...TT, "--version"], { stdout: "ignore", stderr: "ignore" }), 60_000);

// Every test gets its own data and config folders, so the real ones are never
// touched.
let tmp: string;
let dataDir: string;
let configDir: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "tt-exe-"));
  dataDir = path.join(tmp, "data");
  configDir = path.join(tmp, "config");
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));
type Env = Record<string, string | undefined>;
// bun test runs in UTC without setting TZ, so pass its zone on, or tt would
// use the system's and times typed in the tests would be read differently.
const env = (): Env => ({
  ...process.env,
  TT_DATA_DIR: dataDir,
  TT_CONFIG_DIR: configDir,
  TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
});
/**
 * For setup: no TT_DATA_DIR, and a fake home, so the folder used before
 * Phase 6 (which setup offers to copy) is a temporary one too.
 */
const home = () => path.join(tmp, "home");
const setupEnv = (config = configDir): Env => ({
  ...env(),
  TT_DATA_DIR: undefined,
  TT_CONFIG_DIR: config,
  HOME: home(),
  USERPROFILE: home(),
  LOCALAPPDATA: path.join(home(), "AppData", "Local"),
  APPDATA: path.join(home(), "AppData", "Roaming"),
  XDG_DATA_HOME: path.join(home(), ".local", "share"),
  XDG_CONFIG_HOME: path.join(home(), ".config"),
});
/** Where tt kept its data before Phase 6, under the fake home. */
const legacyDir = () =>
  process.platform === "win32"
    ? path.join(home(), "AppData", "Local", "tinytime", "data")
    : process.platform === "darwin"
      ? path.join(home(), "Library", "Application Support", "tinytime", "data")
      : path.join(home(), ".local", "share", "tinytime");

/** A task last worked on `hoursAgo` hours ago, for one hour per session. */
function seedTask(name: string, project: string, hoursAgo: number, extra: Partial<Task> = {}): Task {
  const iso = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  return {
    id: name,
    name,
    project,
    status: "in_progress",
    sessions: [{ start: iso(hoursAgo + 1), end: iso(hoursAgo) }],
    updatedAt: iso(hoursAgo),
    deleted: false,
    ...extra,
  };
}
/** Written as if by another computer. */
const seed = (...tasks: Task[]) =>
  Bun.write(path.join(dataDir, "other-computer.jsonl"), tasks.map((t) => JSON.stringify(t) + "\n").join(""));
const saved = async () => (await loadTasks(dataDir)).tasks;

function run(args: string[], runEnv: Env = env()) {
  const r = Bun.spawnSync([...TT, ...args], { env: runEnv, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

describe("non-interactive commands", () => {
  test("--version", () => {
    const r = run(["--version"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^tt \d+\.\d+\.\d+ \(bun /);
  });

  test("prompt prints the running task without a trailing newline, or nothing", async () => {
    expect(run(["prompt"])).toEqual({ code: 0, out: "", err: "" });
    // 30 minutes earlier, and 53 minutes so far now.
    const iso = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    await seed(
      seedTask("ABC-123 Fix login redirect", "Website", 0, {
        sessions: [{ start: iso(200), end: iso(170) }, { start: iso(53), end: null }],
      }),
    );
    expect(run(["prompt"])).toEqual({ code: 0, out: "▶ ABC-123 Fix login redirect 1:23", err: "" });
    // Before setup there's nothing to show. A prompt (stdout not a terminal) gets no explanation
    // on stderr either; that's only for running it by hand (tested with a PTY below).
    expect(run(["prompt"], setupEnv())).toEqual({ code: 0, out: "", err: "" });
  }, 30_000);

  test("prompt shows a problem briefly instead of an error in every prompt", async () => {
    await Bun.write(path.join(configDir, "config.json"), "{damaged");
    expect(run(["prompt"])).toEqual({ code: 0, out: "tt?", err: "" });
    expect(run(["status"])).toMatchObject({ code: 1, err: expect.stringContaining("are damaged") });
  }, 30_000);

  test("init prints each shell's prompt setup", () => {
    for (const [shell, marker] of [["fish", "fish_right_prompt"], ["bash", "PS1="], ["powershell", "function global:prompt"]]) {
      const r = run(["init", shell!]);
      expect(r.code).toBe(0);
      expect(r.out).toContain(marker!);
      expect(r.out).toContain("tt prompt");
      expect(r.out).toMatch(/^[\x00-\x7f]*$/); // ASCII only, for Windows PowerShell 5.1
    }
    expect(run(["init", "zsh"]).code).toBe(2);
  }, 30_000);

  test("unknown command exits 2 with a message on stderr", () => {
    const r = run(["frobnicate"]);
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain('unknown command "frobnicate"');
  });

  test("no arguments prints the help", () => {
    const r = run([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("tt start");
  });

  test("doctor prints diagnostics", () => {
    const r = run(["doctor"]);
    expect(r.code).toBe(0);
    for (const k of ["bun", "os", "shell", "config file", "data file", "time zone"]) expect(r.out).toContain(k);
    expect(r.out).toMatch(/local time +\w+ \w+ \d+ \d{4} \d{1,2}:\d\d [AP]M GMT/);
  });

  test("bench runs and reports a median", () => {
    const r = run(["bench", "3"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/median\s+[\d.]+ ms/);
  }, 30_000);
});

describe("tracking without menus", () => {
  test("resume, status, pause, and stop, starting from another computer's task", async () => {
    await seed(seedTask("Café review", "Website", 2));

    expect(run(["status"]).out).toBe('No timer is running. 1 paused task: continue with "tt resume".\n');
    expect(run(["resume"])).toEqual({ code: 0, out: "▶ Café review · Website · 1:00\n", err: "" });
    expect(run(["status"]).out).toMatch(/^▶ Café review · Website · 1:00\n  since \d{1,2}:\d\d [AP]M \(0:00 this session\)\n$/);
    expect(run(["resume"])).toMatchObject({ code: 1, err: expect.stringContaining("already running") });
    expect(run(["pause"]).out).toBe("Paused: Café review · Website · 1:00\n");
    expect(run(["pause"])).toEqual({ code: 1, out: "", err: "tt: no timer is running\n" });
    expect(run(["resume"]).code).toBe(0);
    expect(run(["stop"]).out).toBe("✔ Done: Café review · Website · 1:00\n");
    expect(run(["stop"]).code).toBe(1);
    expect(run(["status"]).out).toBe("No timer is running.\n");

    const [task, ...rest] = await saved();
    expect(rest).toEqual([]);
    expect(task!.status).toBe("done");
    expect(task!.sessions).toHaveLength(3);
    expect(task!.sessions.every((s) => s.end !== null)).toBe(true);
  }, 30_000);

  test("stop with two timers running finishes the newest and pauses the other", async () => {
    const running = (h: number) => ({ sessions: [{ start: new Date(Date.now() - h * 3_600_000).toISOString(), end: null }] });
    await seed(seedTask("Older", "Admin", 0, running(2)), seedTask("Newer", "Admin", 0, running(1)));
    expect(run(["stop"]).out).toBe("Paused: Older · Admin · 2:00\n✔ Done: Newer · Admin · 1:00\n");
  });

  test("commands that need a menu fail without a TTY instead of hanging", async () => {
    await seed(seedTask("A", "Admin", 1), seedTask("B", "Admin", 2));
    for (const command of ["start", "resume", "stop", "edit"]) {
      const r = run([command]);
      expect(r.code).toBe(2);
      expect(r.err).toContain("interactive terminal");
    }
    expect((await saved()).every((t) => t.sessions.length === 1 && t.status === "in_progress")).toBe(true);
  });

  test("report with dates, and its errors", async () => {
    // Compiled executables ignore TZ on Windows and use the system's zone, so
    // these are around midday UTC: the same date nearly everywhere. Sessions
    // crossing midnight are tested in report.test.ts.
    const day = (d: number, h: number) => new Date(Date.UTC(2026, 0, d, h)).toISOString();
    await seed(
      seedTask("Café review", "Website", 0, { sessions: [{ start: day(5, 11), end: day(5, 13) }] }),
      seedTask("Invoices", "Admin", 0, { sessions: [{ start: day(6, 10), end: day(6, 13) }] }),
    );
    const all = "3:00  Admin\n└─ 3:00  Invoices\n\n2:00  Website\n└─ 2:00  Café review\n\n5:00  Total\n";
    expect(run(["report", "--to", "2026-01-31"])).toEqual({ code: 0, out: `Report: 2026-01-05 to 2026-01-31\n\n${all}`, err: "" });
    expect(run(["report", "--from", "2026-01-05", "--to", "2026-01-05"]).out).toBe(
      "Report: 2026-01-05 to 2026-01-05\n\n2:00  Website\n└─ 2:00  Café review\n\n2:00  Total\n",
    );
    expect(run(["report", "--from=2026-01-07", "--to=2026-01-08"]).out).toContain("No time was tracked.");
    expect(run(["report", "--from", "monday"])).toMatchObject({ code: 2, out: "", err: expect.stringContaining("YYYY-MM-DD") });
    expect(run(["report", "--from", "2026-01-07", "--to", "2026-01-06"])).toMatchObject({ code: 2, out: "" });
    // Without dates it asks for them, which needs a terminal.
    expect(run(["report"])).toMatchObject({ code: 2, out: "", err: expect.stringContaining("tt report --from") });
  }, 30_000);

  test("unreadable data is reported, and the rest still works", async () => {
    await Bun.write(path.join(dataDir, "broken.jsonl"), "{oops\n" + JSON.stringify(seedTask("A", "Admin", 1)) + "\n");
    const r = run(["status"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("broken.jsonl:1");
    expect(r.out).toContain("1 paused task");
  });

  test("--ago and --at: resume, pause and stop at earlier times", async () => {
    const t = seedTask("Café review", "Website", 3); // 4 to 3 hours ago
    await seed(t);
    const r = run(["resume", "--ago", "2h"]);
    expect(r).toMatchObject({ code: 0, out: expect.stringMatching(/^▶ Café review · Website · 3:00\n  as of \d{1,2}:\d\d [AP]M\n$/) });
    // A time before the session started is refused, and nothing changes.
    // (--ago, not a typed time: compiled executables ignore TZ on Windows.)
    expect(run(["pause", "--ago", "3h"])).toMatchObject({ code: 1, err: expect.stringContaining("has been running since") });
    expect(run(["stop", "--ago", "1h30m"]).out).toMatch(/^✔ Done: Café review · Website · 1:30\n  as of /);
    const [done] = await saved();
    expect(done!.status).toBe("done");
    // Each run has its own "now", a moment apart.
    expect(Date.parse(done!.sessions[1]!.end!) - Date.parse(done!.sessions[1]!.start)).toBeWithin(30 * 60_000, 30 * 60_000 + 10_000);
  }, 30_000);

  test("--at and --ago errors", async () => {
    await seed(seedTask("A", "Admin", 1));
    expect(run(["resume", "--ago", "20"])).toMatchObject({ code: 2, err: expect.stringContaining("needs a unit") });
    expect(run(["resume", "--at", "lunch"])).toMatchObject({ code: 2, err: expect.stringContaining("--at: Use H:MM") });
    expect(run(["resume", "--at", "2999-01-01 9:00 AM"])).toMatchObject({ code: 1, err: expect.stringContaining("in the future") });
    expect(run(["resume", "--ago", "10m", "--at", "9:00"])).toMatchObject({ code: 2, err: expect.stringContaining("only once") });
    expect(run(["status", "--ago", "10m"]).code).toBe(2);
    // A paused task can be marked done, but not "then".
    expect(run(["stop", "--ago", "10m"])).toMatchObject({ code: 1, err: expect.stringContaining('run "tt stop" alone') });
    // A paused task can't be resumed before it was paused.
    expect(run(["resume", "--ago", "2h"])).toMatchObject({ code: 1, err: expect.stringContaining("was last paused at") });
    expect((await saved())[0]!.sessions).toHaveLength(1);
  }, 30_000);
});

describe("setup and sharing a folder", () => {
  test("before setup, commands say how to set up instead of hanging", () => {
    for (const command of ["status", "start", "report"]) {
      expect(run([command], setupEnv())).toMatchObject({ code: 2, out: "", err: expect.stringContaining('Run "tt setup"') });
    }
    expect(run(["setup"], setupEnv())).toMatchObject({ code: 2, err: expect.stringContaining("--folder PATH --name NAME") });
    expect(run(["doctor"], setupEnv()).out).toMatch(/config file +.*\(not set up yet/);
  }, 30_000);

  test("setup with --folder and --name", async () => {
    const folder = path.join(tmp, "Dropbox", "tinytime");
    // Only the last folder is created, so a typo doesn't make a new tree.
    expect(run(["setup", "--folder", folder, "--name", "laptop"], setupEnv())).toMatchObject({
      code: 2,
      err: expect.stringContaining("doesn't exist"),
    });
    await Bun.write(path.join(tmp, "Dropbox", "other.txt"), "");
    expect(run(["setup", "--folder", folder, "--name", "Laptop 1"], setupEnv())).toMatchObject({
      code: 2,
      err: expect.stringContaining("lowercase"),
    });
    const r = run(["setup", "--folder", folder, "--name", "laptop"], setupEnv());
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(r.out).toContain(path.join(folder, "laptop.jsonl"));
    expect(await Bun.file(path.join(configDir, "config.json")).json()).toEqual({ dataDir: folder, computer: "laptop" });
    expect(run(["status"], setupEnv()).out).toBe("No timer is running.\n");
    expect(run(["doctor"], setupEnv()).out).toContain(path.join(folder, "laptop.jsonl"));
  }, 30_000);

  test("old data is pointed out, not copied, without a terminal", async () => {
    await Bun.write(path.join(legacyDir(), "old-pc.jsonl"), JSON.stringify(seedTask("Old", "Admin", 5)) + "\n");
    const folder = path.join(tmp, "synced");
    const r = run(["setup", "--folder", folder, "--name", "laptop"], setupEnv());
    expect(r.out).toContain(`1 task from before setup is in ${legacyDir()}`);
    expect(run(["status"], setupEnv()).out).toBe("No timer is running.\n");
  }, 30_000);

  test("two computers: a task started on one is seen, stopped and reported on the other", async () => {
    const folder = path.join(tmp, "Dropbox");
    const laptop = setupEnv(path.join(tmp, "laptop-config"));
    const desktop = setupEnv(path.join(tmp, "desktop-config"));
    expect(run(["setup", "--folder", folder, "--name", "laptop"], laptop).code).toBe(0);
    // The laptop tracked a task earlier.
    await Bun.write(path.join(folder, "laptop.jsonl"), JSON.stringify(seedTask("Café review", "Website", 3)) + "\n");
    // The same name can't be used by a second computer.
    expect(run(["setup", "--folder", folder, "--name", "laptop"], desktop)).toMatchObject({
      code: 2,
      err: expect.stringContaining("already used"),
    });
    const r = run(["setup", "--folder", folder, "--name", "desktop"], desktop);
    expect(r.out).toContain("Also reading: laptop");

    expect(run(["resume", "--ago", "1h"], desktop).code).toBe(0);
    expect(run(["prompt"], laptop).out).toBe("▶ Café review 2:00");
    expect(run(["stop"], laptop).out).toBe("✔ Done: Café review · Website · 2:00\n");
    expect(run(["status"], desktop).out).toBe("No timer is running.\n");
    const today = formatDateTime(new Date()).slice(0, 10);
    const yesterday = formatDateTime(new Date(Date.now() - 86_400_000)).slice(0, 10);
    expect(run(["report", "--from", yesterday, "--to", today], desktop).out).toContain("2:00  Total");
    // Each computer wrote only to its own file.
    const lines = async (name: string) => (await Bun.file(path.join(folder, `${name}.jsonl`)).text()).trim().split("\n");
    expect(await lines("laptop")).toHaveLength(2);
    expect(await lines("desktop")).toHaveLength(1);
  }, 30_000);
});

const KEY = { down: "\x1b[B", up: "\x1b[A", enter: "\r", ctrlC: "\x03", left: "\x1b[D", esc: "\x1b" };
/** Clears a prefilled text box. */
const CLEAR = "\x7f".repeat(30);
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");

/**
 * Drives the menu in a pseudo-terminal. Before each step's keys are sent, its
 * text must appear in the output that followed the previous step's keys.
 */
async function drive(
  steps: { waitFor: string; send: string }[],
  args: string[],
  afterFirstStep?: () => Promise<void>,
  runEnv: Env = env(),
) {
  let screen = "";
  const decoder = new TextDecoder();
  const proc = Bun.spawn([...TT, ...args], {
    env: runEnv,
    terminal: { cols: 100, rows: 30, data: (_t, d) => void (screen += decoder.decode(d, { stream: true })) },
  });
  let cursor = 0;
  const waitFor = async (text: string) => {
    const deadline = Date.now() + 10_000;
    while (!strip(screen).slice(cursor).includes(text)) {
      if (Date.now() > deadline) {
        proc.kill();
        throw new Error(`timed out waiting for "${text}". Screen since the last keys:\n${strip(screen).slice(cursor)}`);
      }
      await Bun.sleep(20);
    }
  };
  for (const [i, step] of steps.entries()) {
    if (i === 1) await afterFirstStep?.();
    await waitFor(step.waitFor);
    cursor = strip(screen).length;
    proc.terminal!.write(step.send);
  }
  const code = await proc.exited;
  proc.terminal!.close();
  return { code, screen: strip(screen), after: strip(screen).slice(cursor) };
}

describe.skipIf(process.platform === "win32")("interactive menus (PTY)", () => {
  test("prompt run by hand in a terminal explains why it shows nothing", async () => {
    const notSetUp = await drive([], ["prompt"], undefined, setupEnv());
    expect(notSetUp.code).toBe(0);
    expect(notSetUp.screen).toContain('isn\'t set up. Run "tt setup"');
    const notRunning = await drive([], ["prompt"]);
    expect(notRunning.screen).toContain("no timer is running");
    await seed(seedTask("Running", "Admin", 0, { sessions: [{ start: new Date().toISOString(), end: null }] }));
    const running = await drive([], ["prompt"]);
    expect(running.screen.trim()).toBe("▶ Running 0:00"); // no explanation when there is something to show
  }, 20_000);

  test("first task ever: empty names are rejected, then name and project are typed", async () => {
    const r = await drive(
      [
        { waitFor: "Task name", send: KEY.enter },
        { waitFor: "Name can't be empty", send: "Écrire tests" },
        { waitFor: "Écrire tests", send: KEY.enter },
        { waitFor: "Project name", send: "Website" },
        { waitFor: "Website", send: KEY.enter },
      ],
      ["start"],
    );
    expect(r.code).toBe(0);
    expect(r.after).toContain("▶ Écrire tests · Website · 0:00");
    expect(await saved()).toMatchObject([{ name: "Écrire tests", project: "Website", sessions: [{ end: null }] }]);
  }, 20_000);

  test("clone a recent task, which pauses the running one", async () => {
    const start = new Date(Date.now() - 30 * 60_000).toISOString();
    await seed(
      seedTask("Running", "Admin", 0, { sessions: [{ start, end: null }] }),
      seedTask("ABC-123 Fix login", "Website", 2, { status: "done" }),
      seedTask("ABC-130 Café menu ünïcödé", "Platform", 3),
    );
    const r = await drive(
      [
        { waitFor: "Start which task?", send: KEY.down },
        { waitFor: "(Platform)", send: KEY.enter }, // the hint shows on the highlighted task
      ],
      ["start"],
    );
    expect(r.code).toBe(0);
    expect(r.after).toContain("Paused: Running · Admin · 0:30");
    expect(r.after).toContain("▶ ABC-130 Café menu ünïcödé · Platform · 0:00");
    const tasks = await saved();
    expect(tasks).toHaveLength(4);
    expect(tasks.filter((t) => t.sessions.some((s) => s.end === null))).toMatchObject([{ project: "Platform" }]);
  }, 20_000);

  test("new task: the most recent project is preselected", async () => {
    await seed(seedTask("A", "Admin", 5), seedTask("B", "Website", 1));
    const r = await drive(
      [
        { waitFor: "Start which task?", send: KEY.up }, // wraps to "New task…"
        { waitFor: "● New task", send: KEY.enter },
        { waitFor: "Task name", send: "C" },
        { waitFor: "C", send: KEY.enter },
        { waitFor: "● Website", send: KEY.enter },
      ],
      ["start"],
    );
    expect(r.code).toBe(0);
    expect(r.after).toContain("▶ C · Website · 0:00");
  }, 20_000);

  test("resume lists several paused tasks, most recent first", async () => {
    await seed(seedTask("Older", "Admin", 5), seedTask("Newer", "Admin", 1), seedTask("Finished", "Admin", 0, { status: "done" }));
    const r = await drive([{ waitFor: "● Newer", send: KEY.enter }], ["resume"]);
    expect(r.code).toBe(0);
    expect(r.screen).not.toContain("Finished");
    expect(r.after).toContain("▶ Newer · Admin · 1:00");
    expect((await saved()).find((t) => t.name === "Newer")!.sessions).toHaveLength(2);
  }, 20_000);

  test("stop with no timer marks a paused task done without resuming it", async () => {
    const paused = seedTask("Paused", "Admin", 1);
    await seed(paused);
    const r = await drive([{ waitFor: "● Paused", send: KEY.enter }], ["stop"]);
    expect(r.code).toBe(0);
    expect(r.after).toContain("✔ Done: Paused · Admin · 1:00");
    expect(await saved()).toMatchObject([{ status: "done", sessions: paused.sessions }]);
  }, 20_000);

  test("a task finished elsewhere while the menu was open isn't resumed", async () => {
    const a = seedTask("A", "Admin", 1);
    await seed(a, seedTask("B", "Admin", 2));
    const r = await drive([{ waitFor: "● A", send: "" }, { waitFor: "", send: KEY.enter }], ["resume"], async () => {
      await seed({ ...a, status: "done", updatedAt: new Date().toISOString() }, seedTask("B", "Admin", 2));
    });
    expect(r.code).toBe(1);
    expect(r.after).toContain("no longer paused");
  }, 20_000);

  test("Ctrl+C at any step cancels with exit code 130 and changes nothing", async () => {
    const steps = [
      { waitFor: "Task name", send: "X" },
      { waitFor: "X", send: KEY.enter },
      { waitFor: "Project name", send: KEY.ctrlC },
    ];
    for (const s of [[{ waitFor: "Task name", send: KEY.ctrlC }], steps]) {
      const r = await drive(s, ["start"]);
      expect(r.code).toBe(130);
      expect(r.after).toContain("Cancelled. Nothing was changed.");
      expect(await saved()).toEqual([]);
    }
  }, 20_000);

  describe("report", () => {
    const old = { sessions: [{ start: new Date(2026, 0, 5, 9).toISOString(), end: new Date(2026, 0, 5, 11).toISOString() }] };

    test("pressing Enter throughout reports today, with tasks kept separate", async () => {
      const now = { sessions: [{ start: new Date().toISOString(), end: null }] };
      await seed(
        seedTask("Old", "Admin", 0, old),
        seedTask("Now", "Website", 0, now),
        seedTask("Now", "Website", 0, { ...now, id: "Now again" }),
      );
      const r = await drive(
        [
          { waitFor: "Start date", send: KEY.enter },
          { waitFor: "End date", send: KEY.enter },
          { waitFor: "● No", send: KEY.enter },
        ],
        ["report"],
      );
      expect(r.code).toBe(0);
      expect(r.after).toMatch(/Report: (\d{4}-\d\d-\d\d) to \1/);
      expect(r.after).toMatch(/├─ 0:00  Now \(started \S+ \d{1,2}:\d\d [AP]M, running\)/);
      expect(r.after).toMatch(/└─ 0:00  Now \(started \S+ \d{1,2}:\d\d [AP]M, running\)/);
      expect(r.after).not.toContain("Old");
    }, 20_000);

    test("a cleared start date means the first entry; bad dates are rejected until fixed; tasks can be combined", async () => {
      await seed(seedTask("Old", "Admin", 0, old), seedTask("Old", "Admin", 0, { ...old, id: "Old again" }));
      const r = await drive(
        [
          { waitFor: "Start date", send: CLEAR + "monday" },
          { waitFor: "monday", send: KEY.enter },
          { waitFor: "isn't a date", send: CLEAR },
          { waitFor: "first entry", send: KEY.enter },
          { waitFor: "End date", send: CLEAR + "2026-01-31" },
          { waitFor: "2026-01-31", send: KEY.enter },
          { waitFor: "Combine tasks", send: KEY.left },
          { waitFor: "● Yes", send: KEY.enter },
        ],
        ["report"],
      );
      expect(r.code).toBe(0);
      expect(r.after).toContain("Report: 2026-01-05 to 2026-01-31");
      expect(r.after).toContain("└─ 4:00  Old (2 tasks)");
      expect(r.after).toContain("4:00  Total");
    }, 20_000);
  });

  describe("edit", () => {
    const local = (iso: string, minutes = 0) => formatDateTime(new Date(Date.parse(iso) + minutes * 60_000));

    test("rename, and an end before the start is rejected until fixed", async () => {
      const t = seedTask("Café review", "Website", 2);
      await seed(seedTask("Other", "Admin", 1), t);
      const start = t.sessions[0]!.start;
      const r = await drive(
        [
          { waitFor: "Edit which task?", send: "café" },
          { waitFor: "Café review", send: KEY.enter },
          { waitFor: "Rename", send: KEY.enter },
          { waitFor: "Task name", send: CLEAR + "Café review v2" },
          { waitFor: "v2", send: KEY.enter },
          { waitFor: "Save changes", send: KEY.up + KEY.up },
          { waitFor: "● Change times", send: KEY.enter },
          { waitFor: "Which session?", send: KEY.enter },
          { waitFor: "Change start", send: KEY.down },
          { waitFor: "● Change end", send: KEY.enter },
          { waitFor: "End (", send: CLEAR + local(start, -1) },
          { waitFor: local(start, -1), send: KEY.enter },
          { waitFor: "can't end before it starts", send: CLEAR + local(start, 30) },
          { waitFor: local(start, 30), send: KEY.enter },
          { waitFor: "● Back", send: KEY.enter },
          { waitFor: "● Save changes", send: KEY.enter },
        ],
        ["edit"],
      );
      expect(r.code).toBe(0);
      // 0:29 or 0:30: typed times have no seconds, and the seeded start does.
      expect(r.after).toMatch(/Saved\. Paused: Café review v2 · Website · 0:(29|30)/);
      const saved = (await loadTasks(dataDir)).tasks.find((x) => x.id === t.id)!;
      expect(saved).toMatchObject({ name: "Café review v2", sessions: [{ start }] }); // left as it was, seconds and all
      expect(formatDateTime(new Date(saved.sessions[0]!.end!))).toBe(local(start, 30));
    }, 30_000);

    test("delete a task after confirming", async () => {
      await seed(seedTask("Keep", "Admin", 1), seedTask("Mistake", "Admin", 2));
      const r = await drive(
        [
          { waitFor: "Edit which task?", send: "Mistake" },
          { waitFor: "Mistake", send: KEY.enter },
          { waitFor: "Delete this task", send: KEY.down.repeat(4) },
          { waitFor: "● Delete this task", send: KEY.enter },
          { waitFor: "Delete \"Mistake\"", send: KEY.left },
          { waitFor: "● Yes", send: KEY.enter },
        ],
        ["edit"],
      );
      expect(r.code).toBe(0);
      expect(r.after).toContain("Deleted: Mistake · Admin");
      expect((await saved()).map((t) => t.name)).toEqual(["Keep"]);
    }, 20_000);

    test("an added session can't overlap another one; Esc then discards every change", async () => {
      const t = seedTask("A", "Admin", 3);
      await seed(t);
      const r = await drive(
        [
          { waitFor: "Edit which task?", send: KEY.enter },
          { waitFor: "Rename", send: KEY.down.repeat(3) },
          { waitFor: "● Change times", send: KEY.enter },
          { waitFor: "Add a session", send: KEY.up + KEY.up },
          { waitFor: "● Add a session", send: KEY.enter },
          { waitFor: "Start (", send: local(t.sessions[0]!.start, 10) },
          { waitFor: local(t.sessions[0]!.start, 10), send: KEY.enter },
          { waitFor: "overlaps another session", send: CLEAR + local(t.sessions[0]!.end!, 60) },
          { waitFor: local(t.sessions[0]!.end!, 60), send: KEY.enter },
          { waitFor: "End (", send: local(t.sessions[0]!.end!, 90) },
          { waitFor: local(t.sessions[0]!.end!, 90), send: KEY.enter },
          { waitFor: "● Back", send: KEY.esc },
        ],
        ["edit"],
      );
      expect(r.code).toBe(130);
      expect(r.after).toContain("Cancelled. Nothing was changed.");
      expect(await saved()).toEqual([t]);
    }, 30_000);

    test("the only session can't be deleted", async () => {
      await seed(seedTask("A", "Admin", 3));
      const r = await drive(
        [
          { waitFor: "Edit which task?", send: KEY.enter },
          { waitFor: "Rename", send: KEY.down.repeat(3) },
          { waitFor: "● Change times", send: KEY.enter },
          { waitFor: "Which session?", send: KEY.enter },
          { waitFor: "Change start", send: KEY.up + KEY.up },
          { waitFor: "● Delete this session", send: KEY.enter },
          { waitFor: "at least one session", send: KEY.ctrlC },
        ],
        ["edit"],
      );
      expect(r.code).toBe(130);
    }, 20_000);
  });

  test("start --ago: pauses the running task and starts the new one at that time", async () => {
    const start = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await seed(seedTask("Running", "Admin", 0, { sessions: [{ start, end: null }] }), seedTask("Clone me", "Website", 3, { status: "done" }));
    const r = await drive([{ waitFor: "Start which task?", send: KEY.enter }], ["start", "--ago", "30m"]);
    expect(r.code).toBe(0);
    expect(r.after).toContain("Paused: Running · Admin · 1:30");
    expect(r.after).toContain("▶ Clone me · Website · 0:30");
    expect(r.after).toMatch(/as of \d{1,2}:\d\d [AP]M/);
  }, 20_000);

  test("first run: setup asks for the folder and name, copies old data, then runs the command", async () => {
    await Bun.write(path.join(legacyDir(), "old-pc.jsonl"), JSON.stringify(seedTask("Old", "Admin", 5)) + "\n");
    const r = await drive(
      [
        { waitFor: "Synced folder", send: "~/synced" },
        { waitFor: "~/synced", send: KEY.enter },
        { waitFor: "A name for this computer", send: "\x7f".repeat(60) + "Laptop" },
        { waitFor: "Laptop", send: KEY.enter },
        { waitFor: "lowercase", send: "\x7f".repeat(6) + "laptop" },
        { waitFor: "laptop", send: KEY.enter },
        { waitFor: "Copy the 1 task", send: KEY.enter }, // Yes is preselected
      ],
      ["status"],
      undefined,
      setupEnv(),
    );
    expect(r.code).toBe(0);
    const file = path.join(home(), "synced", "laptop.jsonl");
    expect(r.after).toContain("Copied 1 task");
    expect(r.after).toContain('1 paused task: continue with "tt resume"');
    expect(await Bun.file(path.join(configDir, "config.json")).json()).toEqual({ dataDir: path.dirname(file), computer: "laptop" });
    expect((await loadTasks(path.dirname(file))).tasks.map((t) => t.name)).toEqual(["Old"]);
  }, 30_000);

  test("setup again: a name another computer uses needs confirming", async () => {
    const folder = path.join(tmp, "synced");
    await Bun.write(path.join(folder, "desktop.jsonl"), "");
    const r = await drive(
      [
        { waitFor: "Synced folder", send: folder },
        { waitFor: path.basename(folder), send: KEY.enter },
        { waitFor: "already using this folder: desktop", send: "\x7f".repeat(60) + "desktop" },
        { waitFor: "desktop", send: KEY.enter },
        { waitFor: "already used in this folder", send: KEY.enter }, // No is preselected
        { waitFor: "A name for this computer", send: "\x7f".repeat(60) + "laptop" },
        { waitFor: "laptop", send: KEY.enter },
      ],
      ["setup"],
      undefined,
      setupEnv(),
    );
    expect(r.code).toBe(0);
    expect(r.after).toContain("Also reading: desktop");
    expect(await Bun.file(path.join(configDir, "config.json")).json()).toEqual({ dataDir: folder, computer: "laptop" });
  }, 30_000);
});
