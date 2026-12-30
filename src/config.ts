// Local settings: the synced data folder and this computer's name (PLAN.md,
// "Commands"). They're stored outside the synced folder, in a per-user
// config folder, because the name must be different on every computer.
//
// Only node:* builtins are imported: `tt prompt` loads this on every redraw.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Config {
  /** Absolute path of the synced folder that holds every computer's .jsonl file. */
  dataDir: string;
  /** This computer's name. Its file is `<computer>.jsonl`. */
  computer: string;
}

/** Where this computer reads all files from, and the one file it writes to. */
export interface Location {
  dir: string;
  file: string;
}

/** The per-user config folder. TT_CONFIG_DIR overrides it (used by the tests). */
export function configDir(): string {
  const { env, platform } = process;
  if (env.TT_CONFIG_DIR) return path.resolve(env.TT_CONFIG_DIR);
  const home = os.homedir();
  // Local, not Roaming: the computer name must not follow the user to another PC.
  if (platform === "win32")
    return path.join(
      env.LOCALAPPDATA || path.join(home, "AppData", "Local"),
      "tinytime",
    );
  if (platform === "darwin")
    return path.join(home, "Library", "Application Support", "tinytime");
  return path.join(
    env.XDG_CONFIG_HOME || path.join(home, ".config"),
    "tinytime",
  );
}

export const configFile = () => path.join(configDir(), "config.json");

/** The saved settings, or undefined before setup. Throws if the file is damaged. */
export function readConfig(): Config | undefined {
  const file = configFile();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  let value: any;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (
    typeof value?.dataDir !== "string" ||
    !path.isAbsolute(value.dataDir) ||
    computerNameProblem(value.computer)
  ) {
    throw new Error(
      `the settings in ${file} are damaged. Run "tt setup" to replace them.`,
    );
  }
  return { dataDir: value.dataDir, computer: value.computer };
}

/** Writes the settings through a temporary file, so a crash can't leave half a file. */
export function writeConfig(config: Config): void {
  const file = configFile();
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n");
  renameSync(tmp, file);
}

/**
 * Where to read and write, or undefined before setup. TT_DATA_DIR overrides the
 * folder (for trying things out). Without setup, the file is named after the
 * hostname, as before Phase 6.
 */
export function dataLocation(): Location | undefined {
  const override = process.env.TT_DATA_DIR;
  const config = readConfig();
  if (override)
    return {
      dir: path.resolve(override),
      file: `${config?.computer ?? defaultComputerName()}.jsonl`,
    };
  return config && { dir: config.dataDir, file: `${config.computer}.jsonl` };
}

// --- Computer names ---

const MAX_NAME = 40;

/** Why `name` can't be a computer name, or undefined if it can. */
export function computerNameProblem(name: unknown): string | undefined {
  if (typeof name !== "string" || !name) return "The name can't be empty";
  if (name.length > MAX_NAME) return `Use at most ${MAX_NAME} characters`;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) {
    return "Use lowercase letters, digits, - and _, starting with a letter or digit";
  }
  return undefined;
}

/** A valid computer name made from the hostname, such as "linux-desktop". */
export function defaultComputerName(hostname = os.hostname()): string {
  const name = hostname
    .split(".")[0]!
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+/, "")
    .slice(0, MAX_NAME);
  return name || "computer";
}

// --- Folders ---

/** Turns a typed folder into an absolute path: drops quotes and expands "~". */
export function expandFolder(input: string, home = os.homedir()): string {
  let p = input.trim().replace(/^(["'])(.*)\1$/, "$2");
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\"))
    p = path.join(home, p.slice(1));
  return path.resolve(p);
}

/** The data folder used before Phase 6. Setup offers to copy its tasks. */
export function legacyDataDir(): string {
  const { env, platform } = process;
  const home = os.homedir();
  if (platform === "win32")
    return path.join(
      env.LOCALAPPDATA || path.join(home, "AppData", "Local"),
      "tinytime",
      "data",
    );
  if (platform === "darwin")
    return path.join(
      home,
      "Library",
      "Application Support",
      "tinytime",
      "data",
    );
  return path.join(
    env.XDG_DATA_HOME || path.join(home, ".local", "share"),
    "tinytime",
  );
}

/**
 * The Dropbox folder, if one can be found: from Dropbox's own info.json, or
 * else ~/Dropbox. Used only to prefill the setup question.
 */
export function findDropbox(
  home = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const infoFiles = [
    path.join(home, ".dropbox", "info.json"),
    env.APPDATA && path.join(env.APPDATA, "Dropbox", "info.json"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Dropbox", "info.json"),
  ].filter((f): f is string => !!f);
  for (const file of infoFiles) {
    try {
      const info = JSON.parse(readFileSync(file, "utf8"));
      const folder = info?.personal?.path ?? info?.business?.path;
      if (typeof folder === "string" && existsSync(folder)) return folder;
    } catch {
      // Not there, or not readable: try the next one.
    }
  }
  return [
    path.join(home, "Dropbox"),
    path.join(home, "Library", "CloudStorage", "Dropbox"),
  ].find((f) => existsSync(f));
}
