// `tt setup`, which also runs the first time tt needs its data: choose the
// synced folder and this computer's name (PLAN.md, "Commands" and "Sync").
//
// Values given as --folder and --name aren't asked for, so setup can run
// without a terminal.

import {
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { SetupOptions } from "./cli";
import {
  computerNameProblem,
  configFile,
  defaultComputerName,
  expandFolder,
  findDropbox,
  legacyDataDir,
  readConfig,
  writeConfig,
  type Config,
  type Location,
} from "./config";
import { appendTasks, loadTasks, logFiles, readRecords } from "./store";
import { Exit, openMenu, print, type Menu } from "./ui";

const NOT_SET_UP =
  'tt isn\'t set up yet. Run "tt setup" in a terminal, or "tt setup --folder PATH --name NAME".';

/** Runs setup before a command's first use of the data, then carries on. */
export async function firstRun(): Promise<Location> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Exit(NOT_SET_UP, 2);
  const menu = await openMenu("setup");
  menu.info("Welcome to TinyTime. First, where should your data go?");
  const config = await setup({}, menu);
  return { dir: config.dataDir, file: `${config.computer}.jsonl` };
}

/** `tt setup`. */
export async function runSetup(options: SetupOptions): Promise<void> {
  const needsMenu = options.folder === undefined || options.name === undefined;
  const menu = needsMenu
    ? await openMenu(
        "setup",
        'Or give both values: "tt setup --folder PATH --name NAME".',
      )
    : undefined;
  await setup(options, menu);
}

/** Asks for whatever `options` leaves out, checks it all, and saves it. */
async function setup(
  options: SetupOptions,
  menu: Menu | undefined,
): Promise<Config> {
  // Check what can be checked before anything is created.
  const nameProblem =
    options.name === undefined ? undefined : computerNameProblem(options.name);
  if (nameProblem) throw new Exit(`setup: --name: ${nameProblem}`, 2);
  const current = safeReadConfig(menu);
  const lines: string[] = [];

  let dataDir: string;
  if (options.folder !== undefined) {
    const problem = folderProblem(options.folder);
    if (problem) throw new Exit(`setup: ${problem}`, 2);
    dataDir = expandFolder(options.folder);
  } else {
    const dropbox = findDropbox();
    const suggestion =
      current?.dataDir ?? (dropbox ? path.join(dropbox, "tinytime") : "");
    const typed = await menu!.input(
      "Synced folder for TinyTime's data (every computer uses the same one)",
      folderProblem,
      {
        initialValue: suggestion,
        placeholder: path.join("~", "Dropbox", "tinytime"),
      },
    );
    dataDir = expandFolder(typed);
  }
  mkdirSync(dataDir, { recursive: true });
  checkWritable(dataDir);

  const others = logFiles(dataDir).map((f) => f.replace(/\.jsonl$/, ""));
  // A name that's taken in this folder by another computer would give that
  // file two writers. Keeping this computer's own name is fine.
  const ours = (name: string) =>
    current?.computer === name && current.dataDir === dataDir;
  let computer: string;
  if (options.name !== undefined) {
    if (others.includes(options.name) && !ours(options.name)) {
      throw new Exit(
        `setup: "${options.name}" is already used in ${dataDir}. Choose another name, or run "tt setup" in a terminal to confirm it's this computer.`,
        2,
      );
    }
    computer = options.name;
  } else {
    if (others.length)
      menu!.info(`Computers already using this folder: ${others.join(", ")}`);
    const suggestion = current?.computer ?? defaultComputerName();
    for (;;) {
      computer = await menu!.input(
        "A name for this computer, different on each one",
        (v) => computerNameProblem(v.trim()),
        {
          initialValue: suggestion,
        },
      );
      if (!others.includes(computer) || ours(computer)) break;
      const same = await menu!.confirm(
        `"${computer}" is already used in this folder. Is it this computer, for example before a reinstall? If another computer uses it, choose No.`,
      );
      if (same) break;
    }
  }

  const config: Config = { dataDir, computer };
  writeConfig(config);
  lines.push(
    `Saved. This computer is "${computer}", and its data goes in`,
    `  ${path.join(dataDir, `${computer}.jsonl`)}`,
  );
  const rest = others.filter((o) => o !== computer);
  if (rest.length) lines.push(`Also reading: ${rest.join(", ")}`);
  lines.push(`Settings: ${configFile()}`);
  lines.push(...(await offerOldData(config, menu)));
  if (process.env.TT_DATA_DIR) {
    lines.push(
      `Note: TT_DATA_DIR is set, so this terminal keeps using ${path.resolve(process.env.TT_DATA_DIR)} until it's unset.`,
    );
  }
  if (menu) menu.close(lines);
  else print(lines);
  return config;
}

/** A damaged settings file is replaced by setup, not a reason to stop it. */
function safeReadConfig(menu: Menu | undefined): Config | undefined {
  try {
    return readConfig();
  } catch (err) {
    const message = `${(err as Error).message.replace(/ Run "tt setup".*$/, "")} They'll be replaced.`;
    if (menu) menu.warn(message);
    else process.stderr.write(`tt: ${message}\n`);
    return undefined;
  }
}

/** Why a typed folder can't be used, or undefined if it can. */
export function folderProblem(input: string): string | undefined {
  if (!input.trim()) return "The folder can't be empty";
  const folder = expandFolder(input);
  if (existsSync(folder))
    return statSync(folder).isDirectory()
      ? undefined
      : `${folder} is a file, not a folder`;
  // Only the last part is created, so a typo doesn't make a whole new tree.
  const parent = path.dirname(folder);
  if (!existsSync(parent))
    return `${parent} doesn't exist. Check the path, or create that folder first.`;
  return undefined;
}

export function checkWritable(dir: string) {
  const probe = path.join(dir, `.tt-write-test-${process.pid}`);
  try {
    writeFileSync(probe, "");
    rmSync(probe);
  } catch (err) {
    throw new Exit(
      `setup: can't write to ${dir}: ${(err as Error).message}`,
      1,
    );
  }
}

/** Tasks from before Phase 6 that setup can offer to copy into the synced folder. */
export interface OldData {
  /** The old folder. */
  old: string;
  /** How many tasks, as "1 task" or "3 tasks". */
  count: string;
  n: number;
}

/**
 * Before Phase 6, tasks were kept in a local folder. If there are any and this
 * computer has nothing in the synced folder yet, setup offers to copy them there.
 */
export async function findOldData({
  dataDir,
  computer,
}: Config): Promise<OldData | undefined> {
  const old = legacyDataDir();
  if (path.resolve(old) === path.resolve(dataDir) || !logFiles(old).length)
    return undefined;
  if (existsSync(path.join(dataDir, `${computer}.jsonl`))) return undefined;
  const { tasks } = await loadTasks(old);
  if (!tasks.length) return undefined;
  return {
    old,
    n: tasks.length,
    count: tasks.length === 1 ? "1 task" : `${tasks.length} tasks`,
  };
}

export const copyOldDataQuestion = ({ old, count }: OldData) =>
  `Copy the ${count} tracked before setup (in ${old}) to the synced folder?`;

/** Says where the old tasks are, when there's no menu to ask. */
export const oldDataNote = ({ old, count, n }: OldData) =>
  `${count} from before setup ${n === 1 ? "is" : "are"} in ${old}. To copy ${n === 1 ? "it" : "them"} here, run "tt setup" in a terminal.`;

/**
 * Copies the old tasks, or says they weren't. Copies keep their IDs and times,
 * so they merge as usual. The old folder is left as it is.
 */
export async function copyOldData(
  { dataDir, computer }: Config,
  { old, count }: OldData,
  copy: boolean,
): Promise<string[]> {
  if (!copy)
    return [`Not copied. The tasks from before setup are still in ${old}.`];
  appendTasks(dataDir, (await readRecords(old)).records, `${computer}.jsonl`);
  return [
    `Copied ${count}. The old folder wasn't changed; once you've checked "tt report", you can delete ${old}.`,
  ];
}

async function offerOldData(
  config: Config,
  menu: Menu | undefined,
): Promise<string[]> {
  const found = await findOldData(config);
  if (!found) return [];
  if (!menu) return [oldDataNote(found)];
  return copyOldData(
    config,
    found,
    await menu.confirm(copyOldDataQuestion(found), true),
  );
}
