// The web app's API (src/web/routes.ts and src/web/api.ts), called in-process
// with temporary settings and data, so the real ones are never touched.

import "./isolate";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTasks } from "../src/store";
import type { Task } from "../src/tasks";
import { allowed, API_ROUTES } from "../src/web/routes";

const KEYS = [
  "TT_CONFIG_DIR",
  "TT_DATA_DIR",
  "HOME",
  "XDG_DATA_HOME",
  "LOCALAPPDATA",
  "APPDATA",
  "USERPROFILE",
] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let tmp: string;
let folder: string;

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "tt-web-"));
  folder = path.join(tmp, "synced");
  const home = path.join(tmp, "home");
  Object.assign(process.env, {
    TT_CONFIG_DIR: path.join(tmp, "config"),
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    APPDATA: path.join(home, "AppData", "Roaming"),
  });
  delete process.env.TT_DATA_DIR;
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  // Last: it can throw, and the environment must be restored regardless.
  rmSync(tmp, { recursive: true, force: true });
});

async function api(
  route: string,
  body?: unknown,
): Promise<{ status: number; data: any }> {
  const method = body === undefined ? "GET" : "POST";
  const handler = API_ROUTES[route]?.[method];
  if (!handler) throw new Error(`no ${method} ${route}`);
  const req = new Request(`http://127.0.0.1:4321${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handler(req);
  return { status: res.status, data: await res.json() };
}

const setUp = () => api("/api/setup", { folder, name: "laptop" });
const tasks = async () => (await loadTasks(folder)).tasks;

function seedTask(
  name: string,
  hoursAgo: number,
  extra: Partial<Task> = {},
): Task {
  const iso = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  return {
    id: name,
    name,
    project: "Admin",
    status: "in_progress",
    sessions: [{ start: iso(hoursAgo + 1), end: iso(hoursAgo) }],
    updatedAt: iso(hoursAgo),
    deleted: false,
    ...extra,
  };
}
const seed = (...list: Task[]) =>
  Bun.write(
    path.join(folder, "laptop.jsonl"),
    list.map((t) => JSON.stringify(t) + "\n").join(""),
  );

describe("setup", () => {
  test("before setup, the data commands refuse and say so", async () => {
    const { data } = await api("/api/state");
    expect(data).toMatchObject({
      setUp: false,
      tasks: [],
      prompt: { text: "" },
    });
    expect(data.prompt.hint).toContain("isn't set up");
    const r = await api("/api/start", { name: "A", project: "P" });
    expect(r).toMatchObject({
      status: 400,
      data: { error: expect.stringContaining("isn't set up") },
    });
  });

  test("checks the folder and name, then saves", async () => {
    expect(
      (
        await api("/api/setup", {
          folder: path.join(tmp, "no", "such"),
          name: "laptop",
        })
      ).data.error,
    ).toContain("doesn't exist");
    expect(
      (await api("/api/setup", { folder, name: "Laptop 1" })).data.error,
    ).toContain("lowercase");
    const r = await setUp();
    expect(r.status).toBe(200);
    expect(r.data.lines[0]).toBe(
      `Saved. This computer is "laptop", and its data goes in ${path.join(folder, "laptop.jsonl")}`,
    );
    expect(
      await Bun.file(path.join(tmp, "config", "config.json")).json(),
    ).toEqual({ dataDir: folder, computer: "laptop" });
    expect((await api("/api/setup")).data).toMatchObject({
      current: { computer: "laptop" },
      folder,
      name: "laptop",
    });
    expect((await api("/api/state")).data).toMatchObject({
      setUp: true,
      status: ["No timer is running."],
    });
  });

  test("a name another computer uses needs a Yes; other computers are listed", async () => {
    mkdirSync(folder, { recursive: true });
    await Bun.write(path.join(folder, "desk.jsonl"), "");
    expect((await api("/api/setup/folder", { folder })).data).toEqual({
      dataDir: folder,
      others: ["desk"],
    });
    const asked = await api("/api/setup", { folder, name: "desk" });
    expect(asked.data).toMatchObject({ confirm: "reuse", defaultYes: false });
    expect(
      await Bun.file(path.join(tmp, "config", "config.json")).exists(),
    ).toBe(false);
    expect(
      (await api("/api/setup", { folder, name: "desk", reuse: true })).data
        .lines[0],
    ).toContain('"desk"');
    expect((await setUp()).data.lines).toContain("Also reading: desk");
  });

  test("offers to copy the tasks from before setup", async () => {
    const legacy =
      process.platform === "win32"
        ? path.join(tmp, "home", "AppData", "Local", "tinytime", "data")
        : process.platform === "darwin"
          ? path.join(
              tmp,
              "home",
              "Library",
              "Application Support",
              "tinytime",
              "data",
            )
          : path.join(tmp, "home", ".local", "share", "tinytime");
    await Bun.write(
      path.join(legacy, "old.jsonl"),
      JSON.stringify(seedTask("Old", 5)) + "\n",
    );
    const asked = await setUp();
    expect(asked.data).toMatchObject({
      confirm: "copyOld",
      defaultYes: true,
      message: expect.stringContaining("Copy the 1 task"),
    });
    const r = await api("/api/setup", {
      folder,
      name: "laptop",
      copyOld: true,
    });
    expect(r.data.lines.at(-1)).toContain("Copied 1 task");
    expect((await tasks()).map((t) => t.name)).toEqual(["Old"]);
  });
});

describe("tracking", () => {
  beforeEach(async () => void (await setUp()));

  test("start, pause, resume and stop print what the CLI prints", async () => {
    let r = await api("/api/start", {
      name: "Login",
      project: "Website",
      rate: "85/hr",
      ago: "30m",
    });
    expect(r.data.lines[0]).toBe(
      "▶ Login · Website · 0:30:00 · $42.50 ($85.00/hr)",
    );
    expect(r.data.lines[1]).toMatch(/^ {2}as of .*\d:\d\d [AP]M$/);
    expect((await api("/api/state")).data.prompt.text).toBe("▶ Login 0:30");

    r = await api("/api/pause", {});
    expect(r.data.lines[0]).toMatch(/^Paused: Login · Website · 0:30:0\d/);
    expect(await api("/api/pause", {})).toMatchObject({
      status: 409,
      data: { error: "no timer is running" },
    });

    // Cloning starts a new task with the same name, project, and rate.
    const [login] = await tasks();
    r = await api("/api/start", { cloneId: login!.id });
    expect(r.data.lines).toHaveLength(1);
    expect(await tasks()).toHaveLength(2);

    r = await api("/api/stop", {});
    expect(r.data.lines[0]).toMatch(/^✔ Done: Login · Website/);
    r = await api("/api/resume", {});
    expect(r.data.lines[0]).toMatch(/^▶ Login · Website · 0:30/);
    expect((await api("/api/resume", {})).data.error).toBe(
      'no paused tasks; "Login" is already running',
    );
  });

  test("refuses what the CLI refuses", async () => {
    expect(
      (await api("/api/start", { name: " ", project: "P" })).data.error,
    ).toBe("Name can't be empty");
    expect(
      (await api("/api/start", { name: "A", project: "P", rate: "85" })).data
        .error,
    ).toContain("needs to say /hr or flat");
    expect(
      (
        await api("/api/start", {
          name: "A",
          project: "P",
          at: "9:00",
          ago: "1h",
        })
      ).data.error,
    ).toBe("start: give --at or --ago only once");
    expect(
      (await api("/api/start", { name: "A", project: "P", ago: "20" })).data
        .error,
    ).toContain("needs a unit");
    expect(
      (
        await api("/api/start", {
          name: "A",
          project: "P",
          at: "2999-01-01 9:00 AM",
        })
      ).data.error,
    ).toContain("in the future");
    expect((await api("/api/stop", {})).data.error).toBe(
      "no timer is running and no tasks are paused",
    );
    expect(await tasks()).toEqual([]);
  });

  test("with no timer running, stop marks a chosen paused task done, but not 'then'", async () => {
    await seed(seedTask("A", 1), seedTask("B", 3));
    expect((await api("/api/stop", {})).status).toBe(400);
    expect(
      (await api("/api/stop", { id: "B", ago: "10m" })).data.error,
    ).toContain("nothing to stop then");
    expect((await api("/api/stop", { id: "B" })).data.lines[0]).toMatch(
      /^✔ Done: B · Admin · 1:00:00$/,
    );
    // Two paused tasks: resume needs a choice, and refuses a time before the pause.
    await seed(seedTask("A", 1), seedTask("B", 3));
    expect((await api("/api/resume", {})).status).toBe(400);
    expect(
      (await api("/api/resume", { id: "B", ago: "4h" })).data.error,
    ).toContain("was last paused at");
    expect((await api("/api/resume", { id: "B" })).data.lines.at(-1)).toMatch(
      /^▶ B · Admin · 1:00:00$/,
    );
  });
});

describe("edit and report", () => {
  beforeEach(async () => void (await setUp()));

  test("saves a draft unless the task changed meanwhile, and deletes", async () => {
    await seed(seedTask("A", 1, { rate: { type: "flat", cents: 50000 } }));
    const [a] = await tasks();
    const r = await api("/api/edit", { draft: { ...a, name: "A2" } });
    expect(r.data.lines).toEqual([
      "Saved. Paused: A2 · Admin · 1:00:00 · $500.00 flat",
    ]);
    // The draft was loaded before that save.
    expect(
      (await api("/api/edit", { draft: { ...a, name: "A3" } })).data.error,
    ).toContain("changed meanwhile");
    expect(
      (await api("/api/edit", { draft: { ...a, sessions: "no" } })).status,
    ).toBe(400);
    const [current] = await tasks();
    expect(
      (
        await api("/api/delete", {
          id: current!.id,
          updatedAt: current!.updatedAt,
        })
      ).data.lines,
    ).toEqual(["Deleted: A2 · Admin"]);
    expect(await tasks()).toEqual([]);
  });

  test("bulk: changes several tasks, and says how many needed no change", async () => {
    await seed(
      seedTask("A", 1),
      seedTask("B", 3, { project: "Website" }),
      seedTask("C", 5),
    );
    const r = await api("/api/edit/bulk", {
      tasks: (await tasks()).slice(0, 2),
      changes: { project: " Website ", rate: { type: "hourly", cents: 8500 } },
    });
    expect(r).toEqual({
      status: 200,
      data: {
        lines: [
          "Saved 2 tasks.",
          "Paused: A · Website · 1:00:00 · $85.00 ($85.00/hr)",
          "Paused: B · Website · 1:00:00 · $85.00 ($85.00/hr)",
        ],
      },
    });
    expect(
      (
        await api("/api/edit/bulk", {
          tasks: await tasks(),
          changes: { project: "Website" },
        })
      ).data.lines,
    ).toEqual([
      "Saved 1 task. 2 tasks needed no change.",
      "Paused: C · Website · 1:00:00",
    ]);
    expect(
      (await api("/api/edit/bulk", { tasks: await tasks(), changes: {} })).data
        .lines,
    ).toEqual(["Nothing was changed."]);
    expect(
      (
        await api("/api/edit/bulk", {
          tasks: await tasks(),
          changes: { rate: null, status: "done" },
        })
      ).data.lines[0],
    ).toBe("Saved 3 tasks.");
    for (const t of await tasks()) {
      expect(t.status).toBe("done");
      expect(t).not.toHaveProperty("rate");
    }
  });

  test("bulk: refuses fewer than 2 tasks, times, and bad values, and changes nothing", async () => {
    await seed(seedTask("A", 1), seedTask("B", 3));
    const before = await tasks();
    const [a] = before;
    const error = async (list: unknown, changes: unknown) => {
      const r = await api("/api/edit/bulk", { tasks: list, changes });
      expect(r.status).toBe(400);
      return r.data.error;
    };
    expect(await error([a], { name: "X" })).toBe("Select at least 2 tasks");
    expect(await error([a, a], { name: "X" })).toBe("Select at least 2 tasks");
    expect(await error("all", { name: "X" })).toBe("which tasks?");
    expect(await error([a, null], { name: "X" })).toBe("which tasks?");
    expect(await error(before, undefined)).toBe("which changes?");
    expect(await error(before, { name: "X", sessions: [] })).toBe(
      "times can only be changed on one task at a time",
    );
    expect(await error(before, { deleted: true })).toBe("can't change deleted");
    expect(await error(before, { name: " " })).toBe("Name can't be empty");
    expect(await error(before, { project: "" })).toBe("Project can't be empty");
    expect(await error(before, { rate: "85/hr" })).toBe(
      "that isn't a valid rate",
    );
    expect(await error(before, { status: "running" })).toBe(
      "that isn't a valid status",
    );
    expect((await api("/api/delete/bulk", { tasks: [a] })).data.error).toBe(
      "Select at least 2 tasks",
    );
    expect(await tasks()).toEqual(before);
  });

  test("bulk: all or nothing if one changed meanwhile, and deletes", async () => {
    await seed(seedTask("A", 1), seedTask("B", 3), seedTask("C", 5));
    const loaded = await tasks();
    await api("/api/edit", { draft: { ...loaded[1], name: "B2" } });
    const after = await tasks();
    for (const [route, extra] of [
      ["/api/edit/bulk", { changes: { name: "X" } }],
      ["/api/delete/bulk", {}],
    ] as const) {
      const r = await api(route, { tasks: loaded, ...extra });
      expect(r).toMatchObject({
        status: 409,
        data: { error: expect.stringContaining('"B2" changed meanwhile') },
      });
    }
    expect(await tasks()).toEqual(after);
    expect(
      (
        await api("/api/delete/bulk", {
          tasks: after.filter((t) => t.id !== "C"),
        })
      ).data.lines,
    ).toEqual([
      "Deleted 2 tasks.",
      "Deleted: A · Admin",
      "Deleted: B2 · Admin",
    ]);
    expect((await tasks()).map((t) => t.id)).toEqual(["C"]);
  });

  test("report: empty start is the first entry, empty end is today", async () => {
    await seed(seedTask("A", 1, { rate: { type: "hourly", cents: 8500 } }));
    const r = await api("/api/report", { from: "", to: "", combined: false });
    expect(r.data.lines[0]).toMatch(
      /^Report: \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d$/,
    );
    expect(r.data.lines).toContain("└─ 1:00:00  $85.00  A ($85.00/hr)");
    expect((await api("/api/report", { from: "2026-02-30" })).data.error).toBe(
      "report: 2026-02-30 isn't a real date",
    );
    expect(
      (await api("/api/report", { from: "2026-12-31", to: "2026-01-01" })).data
        .error,
    ).toContain("is after the end date");
  });
});

describe("server", () => {
  test("only this app's own page may send requests", () => {
    const req = (headers: Record<string, string>, method = "POST") =>
      new Request("http://127.0.0.1:4321/api/start", {
        method,
        headers: { "content-type": "application/json", ...headers },
      });
    expect(
      allowed(req({ host: "127.0.0.1:4321", origin: "http://127.0.0.1:4321" })),
    ).toBe(true);
    expect(allowed(req({ host: "localhost:4321" }))).toBe(true);
    expect(
      allowed(req({ host: "127.0.0.1:4321", origin: "https://evil.example" })),
    ).toBe(false);
    expect(allowed(req({ host: "evil.example:4321" }, "GET"))).toBe(false); // DNS rebinding
    expect(
      allowed(
        new Request("http://127.0.0.1:4321/api/start", {
          method: "POST",
          headers: { host: "127.0.0.1:4321", "content-type": "text/plain" },
        }),
      ),
    ).toBe(false);
  });

  test("doctor and bench", async () => {
    expect((await api("/api/doctor")).data.text).toContain("config file");
    expect((await api("/api/bench", { runs: "0" })).data.error).toBe(
      'bench: runs must be an integer from 1 to 1000, got "0"',
    );
  });
});
