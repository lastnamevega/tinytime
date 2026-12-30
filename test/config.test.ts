import "./isolate";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  computerNameProblem,
  configFile,
  dataLocation,
  defaultComputerName,
  expandFolder,
  findDropbox,
  readConfig,
  writeConfig,
} from "../src/config";
import { folderProblem } from "../src/setup";

let tmp: string;
const saved = {
  config: process.env.TT_CONFIG_DIR,
  data: process.env.TT_DATA_DIR,
};
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "tt-config-"));
  process.env.TT_CONFIG_DIR = path.join(tmp, "config");
  delete process.env.TT_DATA_DIR;
});
afterEach(() => {
  for (const [k, v] of [
    ["TT_CONFIG_DIR", saved.config],
    ["TT_DATA_DIR", saved.data],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  // Last: it can throw, and the environment must be restored regardless.
  rmSync(tmp, { recursive: true, force: true });
});

describe("settings", () => {
  test("missing before setup, then saved and read back", () => {
    expect(readConfig()).toBeUndefined();
    expect(dataLocation()).toBeUndefined();
    const dataDir = path.join(tmp, "Dropbox", "tinytime");
    writeConfig({ dataDir, computer: "laptop" });
    expect(readConfig()).toEqual({ dataDir, computer: "laptop" });
    expect(dataLocation()).toEqual({ dir: dataDir, file: "laptop.jsonl" });
  });

  test("TT_DATA_DIR overrides the folder, and keeps the computer name if there is one", () => {
    process.env.TT_DATA_DIR = path.join(tmp, "scratch");
    expect(dataLocation()).toEqual({
      dir: path.join(tmp, "scratch"),
      file: `${defaultComputerName()}.jsonl`,
    });
    writeConfig({ dataDir: path.join(tmp, "real"), computer: "laptop" });
    expect(dataLocation()).toEqual({
      dir: path.join(tmp, "scratch"),
      file: "laptop.jsonl",
    });
  });

  test("a damaged file is an error that says how to fix it", () => {
    for (const text of [
      "{oops",
      "{}",
      JSON.stringify({ dataDir: "relative", computer: "pc" }),
      JSON.stringify({ dataDir: tmp, computer: "Bad Name" }),
    ]) {
      mkdirSync(path.dirname(configFile()), { recursive: true });
      writeFileSync(configFile(), text);
      expect(() => readConfig()).toThrow('Run "tt setup"');
    }
  });
});

test("computer names", () => {
  for (const ok of ["laptop", "linux-desktop", "pc_2", "9"])
    expect(computerNameProblem(ok)).toBeUndefined();
  for (const bad of [
    "",
    "Laptop",
    "my pc",
    "-pc",
    "pc.local",
    "x".repeat(41),
    undefined,
  ]) {
    expect(computerNameProblem(bad)).toBeString();
  }
  expect(defaultComputerName("Linux-Desktop")).toBe("linux-desktop");
  expect(defaultComputerName("Vs-MacBook.local")).toBe("vs-macbook");
  expect(defaultComputerName("my pc/1")).toBe("my-pc-1");
  expect(defaultComputerName("_x")).toBe("x");
  expect(defaultComputerName("")).toBe("computer");
  for (const host of [
    "Linux-Desktop",
    "Vs-MacBook.local",
    "my pc/1",
    "ÉCRAN",
    "x".repeat(80),
  ]) {
    expect(computerNameProblem(defaultComputerName(host))).toBeUndefined();
  }
});

test("typed folders: quotes, ~ and relative paths", () => {
  const home = path.join(tmp, "home");
  expect(expandFolder("~/Dropbox/tt", home)).toBe(
    path.join(home, "Dropbox", "tt"),
  );
  expect(expandFolder("~", home)).toBe(home);
  expect(expandFolder(`  "${path.join(tmp, "a b")}"  `, home)).toBe(
    path.join(tmp, "a b"),
  );
  expect(expandFolder("rel", home)).toBe(path.resolve("rel"));
});

test("a folder must exist, or its parent must", () => {
  writeFileSync(path.join(tmp, "file"), "");
  expect(folderProblem(tmp)).toBeUndefined();
  expect(folderProblem(path.join(tmp, "new"))).toBeUndefined();
  expect(folderProblem(path.join(tmp, "no", "new"))).toContain("doesn't exist");
  expect(folderProblem(path.join(tmp, "file"))).toContain("is a file");
  expect(folderProblem("  ")).toContain("can't be empty");
});

describe("finding Dropbox", () => {
  test("from info.json, personal before business", () => {
    const home = path.join(tmp, "home");
    const [personal, business] = [
      path.join(tmp, "Personal Dropbox"),
      path.join(tmp, "Work Dropbox"),
    ];
    mkdirSync(personal);
    mkdirSync(business);
    mkdirSync(path.join(home, ".dropbox"), { recursive: true });
    const info = path.join(home, ".dropbox", "info.json");
    writeFileSync(
      info,
      JSON.stringify({
        business: { path: business },
        personal: { path: personal },
      }),
    );
    expect(findDropbox(home, {})).toBe(personal);
    writeFileSync(info, JSON.stringify({ business: { path: business } }));
    expect(findDropbox(home, {})).toBe(business);
  });

  test("Windows keeps info.json in AppData", () => {
    const folder = path.join(tmp, "D");
    mkdirSync(folder);
    mkdirSync(path.join(tmp, "Local", "Dropbox"), { recursive: true });
    writeFileSync(
      path.join(tmp, "Local", "Dropbox", "info.json"),
      JSON.stringify({ personal: { path: folder } }),
    );
    expect(
      findDropbox(path.join(tmp, "home"), {
        LOCALAPPDATA: path.join(tmp, "Local"),
      }),
    ).toBe(folder);
  });

  test("else ~/Dropbox, else nothing", () => {
    const home = path.join(tmp, "home");
    expect(findDropbox(home, {})).toBeUndefined();
    mkdirSync(path.join(home, "Dropbox"), { recursive: true });
    expect(findDropbox(home, {})).toBe(path.join(home, "Dropbox"));
  });
});
