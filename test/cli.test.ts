import { describe, expect, test } from "bun:test";
import {
  DEFAULT_BENCH_RUNS,
  formatElapsed,
  formatElapsedMinutes,
  HELP,
  parseArgs,
  SHELLS,
  summarize,
  type Command,
  type TrackingCommand,
  type TrackOptions,
} from "../src/cli";

describe("parseArgs", () => {
  test("tracking commands", () => {
    for (const command of [
      "start",
      "pause",
      "resume",
      "stop",
      "status",
      "edit",
    ] as const) {
      expect(parseArgs([command])).toEqual({
        kind: "track",
        command,
        options: {},
      });
      expect(parseArgs([command, "Some name"]).kind).toBe("error");
    }
  });

  test("--at and --ago", () => {
    const track = (
      command: TrackingCommand,
      options: TrackOptions,
    ): Command => ({ kind: "track", command, options });
    expect(parseArgs(["start", "--at", "9:15"])).toEqual(
      track("start", { at: "9:15" }),
    );
    expect(parseArgs(["stop", "--ago=20m"])).toEqual(
      track("stop", { ago: "20m" }),
    );
    // The value runs up to the next option, so it needs no quotes.
    expect(parseArgs(["pause", "--at", "9:15", "AM"])).toEqual(
      track("pause", { at: "9:15 AM" }),
    );
    expect(parseArgs(["resume", "--at", "2026-12-10", "9:15", "AM"])).toEqual(
      track("resume", { at: "2026-12-10 9:15 AM" }),
    );
    expect(parseArgs(["stop", "--ago", "1h", "30m"])).toEqual(
      track("stop", { ago: "1h 30m" }),
    );
    for (const bad of [
      ["start", "--at"],
      ["start", "--at="],
      ["stop", "--at", "9:15", "--ago", "5m"],
      ["stop", "--ago", "5m", "--ago", "5m"],
      ["status", "--at", "9:15"],
      ["edit", "--ago", "5m"],
      ["start", "--since", "9:15"],
    ]) {
      expect(parseArgs(bad)).toMatchObject({
        kind: "error",
        message: expect.stringMatching(new RegExp(`^${bad[0]}: `)),
      });
    }
  });

  test("edit --bulk", () => {
    expect(parseArgs(["edit", "--bulk"])).toEqual({
      kind: "track",
      command: "edit",
      options: { bulk: true },
    });
    for (const bad of [
      ["edit", "--bulk=yes"],
      ["edit", "--bulk", "Some name"],
      ["edit", "--bulk", "--at", "9:15"],
      ["stop", "--bulk"],
      ["status", "--bulk"],
    ]) {
      expect(parseArgs(bad)).toMatchObject({
        kind: "error",
        message: expect.stringMatching(
          new RegExp(`^${bad[0]}: unexpected argument`),
        ),
      });
    }
  });

  test("setup and init", () => {
    expect(parseArgs(["setup"])).toEqual({ kind: "setup", options: {} });
    expect(
      parseArgs(["setup", "--folder", "~/Dropbox/tt", "--name=laptop"]),
    ).toEqual({
      kind: "setup",
      options: { folder: "~/Dropbox/tt", name: "laptop" },
    });
    for (const bad of [
      ["--folder"],
      ["--name", "--folder", "x"],
      ["--name", "a", "--name", "b"],
      ["laptop"],
    ]) {
      expect(parseArgs(["setup", ...bad])).toMatchObject({
        kind: "error",
        message: expect.stringMatching(/^setup: /),
      });
    }
    for (const shell of SHELLS)
      expect(parseArgs(["init", shell])).toEqual({ kind: "init", shell });
    expect(parseArgs(["init", "pwsh"])).toEqual({
      kind: "init",
      shell: "powershell",
    });
    for (const bad of [[], ["zsh"], ["fish", "bash"]])
      expect(parseArgs(["init", ...bad]).kind).toBe("error");
  });

  test("report dates", () => {
    const [from, to] = ["2026-10-01", "2026-12-31"];
    expect(parseArgs(["report"])).toEqual({ kind: "report", options: {} });
    expect(parseArgs(["report", "--from", from])).toEqual({
      kind: "report",
      options: { from },
    });
    expect(parseArgs(["report", `--to=${to}`, "--from", from])).toEqual({
      kind: "report",
      options: { from, to },
    });
    expect(parseArgs(["report", "--combined"])).toEqual({
      kind: "report",
      options: { combined: true },
    });
    expect(parseArgs(["report", "--combined", "--to", to])).toEqual({
      kind: "report",
      options: { to, combined: true },
    });
    for (const bad of [
      [from],
      ["--combined=no"],
      ["--from"],
      ["--from="],
      ["--from", "--to", to],
      ["--to", to, "--to", to],
      ["--since", from],
    ]) {
      expect(parseArgs(["report", ...bad])).toMatchObject({
        kind: "error",
        message: expect.stringMatching(/^report: /),
      });
    }
  });

  test("simple commands", () => {
    expect(parseArgs([])).toEqual({ kind: "help" });
    expect(parseArgs(["prompt"])).toEqual({ kind: "prompt" });
    expect(parseArgs(["doctor"])).toEqual({ kind: "doctor" });
    for (const v of ["-v", "--version", "version"])
      expect(parseArgs([v])).toEqual({ kind: "version" });
    for (const h of ["-h", "--help", "help"])
      expect(parseArgs([h])).toEqual({ kind: "help" });
  });

  test("bench runs", () => {
    expect(parseArgs(["bench"])).toEqual({
      kind: "bench",
      runs: DEFAULT_BENCH_RUNS,
    });
    expect(parseArgs(["bench", "5"])).toEqual({ kind: "bench", runs: 5 });
    for (const bad of ["0", "-1", "1.5", "abc", "1001"]) {
      expect(parseArgs(["bench", bad]).kind).toBe("error");
    }
  });

  test("web port", () => {
    expect(parseArgs(["web"])).toEqual({ kind: "web" });
    expect(parseArgs(["web", "--port", "8080"])).toEqual({
      kind: "web",
      port: 8080,
    });
    expect(parseArgs(["web", "--port=0"])).toEqual({ kind: "web", port: 0 });
    for (const bad of [
      ["--port"],
      ["--port", "abc"],
      ["--port", "-1"],
      ["--port", "65536"],
      ["--port=1.5"],
      ["8080"],
      ["--port", "1", "--port", "2"],
    ]) {
      expect(parseArgs(["web", ...bad])).toMatchObject({
        kind: "error",
        message: expect.stringMatching(/^web: /),
      });
    }
  });

  test("every form the help lists is accepted", () => {
    const forms = HELP.split("\n")
      .filter((l) => l.startsWith("  tt"))
      .flatMap((l) =>
        l
          .trim()
          .split(/\s{2,}/)[0]!
          .split(", "),
      )
      .map((f) =>
        f
          .replace(/^tt\b ?/, "")
          .replace(" [runs]", "")
          .replace("SHELL", "fish")
          .split(" ")
          .filter(Boolean),
      );
    expect(forms).toContainEqual(["--version"]);
    for (const args of forms) expect(parseArgs(args).kind).not.toBe("error");
  });

  test("unknown command is an error", () => {
    expect(parseArgs(["nope"]).kind).toBe("error");
  });
});

describe("formatElapsed", () => {
  test("formats as H:MM:SS, rounded to the nearest second", () => {
    expect(formatElapsed(0)).toBe("0:00:00");
    expect(formatElapsed(499)).toBe("0:00:00");
    expect(formatElapsed(500)).toBe("0:00:01");
    expect(formatElapsed(59_499)).toBe("0:00:59");
    expect(formatElapsed(59_500)).toBe("0:01:00");
    expect(formatElapsed(3_599_500)).toBe("1:00:00");
    expect(formatElapsed(83 * 60_000)).toBe("1:23:00");
    expect(formatElapsed(25 * 3_600_000 + 5 * 60_000 + 7_000)).toBe("25:05:07");
  });

  test("the prompt's shorter form leaves off the seconds of the same rounded time", () => {
    expect(formatElapsedMinutes(59_000)).toBe("0:00");
    expect(formatElapsedMinutes(59_500)).toBe("0:01"); // formatElapsed shows 0:01:00
    expect(formatElapsedMinutes(25 * 3_600_000 + 5 * 60_000 + 7_000)).toBe(
      "25:05",
    );
  });

  test("clamps negative durations (clock skew) to zero", () => {
    expect(formatElapsed(-5_000)).toBe("0:00:00");
    expect(formatElapsedMinutes(-5_000)).toBe("0:00");
  });
});

describe("summarize", () => {
  test("odd and even sample counts", () => {
    expect(summarize([3, 1, 2])).toEqual({
      runs: 3,
      min: 1,
      median: 2,
      p95: 3,
      max: 3,
    });
    expect(summarize([4, 1, 3, 2]).median).toBe(2.5);
  });

  test("p95 of 20 samples is the 19th smallest", () => {
    const s = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(summarize(s).p95).toBe(19);
  });

  test("rejects empty input", () => {
    expect(() => summarize([])).toThrow();
  });
});
