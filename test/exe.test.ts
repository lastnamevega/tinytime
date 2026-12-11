// End-to-end tests that run `tt` as a separate process.
// By default they run the source with Bun. Set TT_BIN to test a compiled
// executable instead, e.g. `TT_BIN=./dist/tt bun test`.
// The PTY menu tests need Bun.Terminal, which is POSIX-only, so they are
// skipped on Windows; the manual test plan (TESTING.md) covers Windows menus.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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

// Every test gets its own data folder, so the real one is never touched.
let dataDir: string;
beforeEach(() => void (dataDir = mkdtempSync(path.join(os.tmpdir(), "tt-exe-"))));
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));
// bun test runs in UTC without setting TZ, so pass its zone on, or tt would
// use the system's and times typed in the tests would be read differently.
const env = () => ({ ...process.env, TT_DATA_DIR: dataDir, TZ: Intl.DateTimeFormat().resolvedOptions().timeZone });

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

function run(args: string[]) {
  const r = Bun.spawnSync([...TT, ...args], { env: env(), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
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

  test("no arguments prints the help", () => {
    const r = run([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("tt start");
  });

  test("doctor prints diagnostics", () => {
    const r = run(["doctor"]);
    expect(r.code).toBe(0);
    for (const k of ["bun", "os", "shell", "config dir", "time zone"]) expect(r.out).toContain(k);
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
});

const KEY = { down: "\x1b[B", up: "\x1b[A", enter: "\r", ctrlC: "\x03", left: "\x1b[D", esc: "\x1b" };
/** Clears a prefilled text box. */
const CLEAR = "\x7f".repeat(30);
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");

/**
 * Drives the menu in a pseudo-terminal. Before each step's keys are sent, its
 * text must appear in the output that followed the previous step's keys.
 */
async function drive(steps: { waitFor: string; send: string }[], args: string[], afterFirstStep?: () => Promise<void>) {
  let screen = "";
  const decoder = new TextDecoder();
  const proc = Bun.spawn([...TT, ...args], {
    env: env(),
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
});
