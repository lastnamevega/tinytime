// Shared pieces of the interactive commands: menus, output, and saving changes.

import {
  amountCents,
  formatMoney,
  formatRate,
  parseRate,
  RATE_HINT,
  type Rate,
} from "./billing";
import { formatElapsed } from "./cli";
import { dataLocation } from "./config";
import { taskOption, type Option } from "./editing";
import { appendTasks, loadTasks } from "./store";
import { elapsedMs, isRunning, type Task } from "./tasks";

/** Ends a command early with a message and exit code. */
export class Exit extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

/**
 * Applies a change and returns the changed copies.
 * It reloads first, because the data may have changed while a menu was open.
 */
export async function save(
  change: (tasks: Task[], now: Date) => Task[],
): Promise<{ changed: Task[]; now: Date }> {
  const location = dataLocation();
  if (!location) throw new Exit('tt isn\'t set up yet. Run "tt setup".', 2);
  const { tasks } = await loadTasks(location.dir);
  const now = new Date();
  const changed = change(tasks, now);
  appendTasks(location.dir, changed, location.file);
  return { changed, now };
}

/** Like save, but returns one line describing each changed task. */
export async function commit(
  change: (tasks: Task[], now: Date) => Task[],
): Promise<string[]> {
  const { changed, now } = await save(change);
  return changed.map((t) => describe(t, now));
}

export function describe(t: Task, now: Date): string {
  const prefix = t.deleted
    ? "Deleted:"
    : isRunning(t)
      ? "▶"
      : t.status === "done"
        ? "✔ Done:"
        : "Paused:";
  const ms = elapsedMs(t, now);
  return `${prefix} ${t.name} · ${t.project} · ${formatElapsed(ms)}${t.rate ? ` · ${describeAmount(t.rate, ms)}` : ""}`;
}

/** "$127.50 ($85.00/hr)", or just "$500.00 flat", where the amount is the rate. */
const describeAmount = (rate: Rate, ms: number) =>
  rate.type === "flat"
    ? formatRate(rate)
    : `${formatMoney(amountCents(rate, ms))} (${formatRate(rate)})`;

export function taskOptions(tasks: Task[]) {
  const now = new Date();
  return tasks.map((t) => taskOption(t, now));
}

export function print(lines: string[]) {
  process.stdout.write(lines.join("\n") + "\n");
}

export type { Option };
export type Menu = Awaited<ReturnType<typeof openMenu>>;

/**
 * Thin wrapper over @clack/prompts that turns Ctrl+C and Esc into an Exit.
 * `alternative` says what to do instead if there's no terminal.
 */
export async function openMenu(command: string, alternative?: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    const message = `${command} needs an interactive terminal here (stdin and stdout must be a TTY)`;
    throw new Exit(alternative ? `${message}. ${alternative}` : message, 2);
  }
  const p = await import("@clack/prompts");
  const orCancel = <T>(value: T): Exclude<T, symbol> => {
    if (typeof value !== "symbol") return value as Exclude<T, symbol>;
    p.cancel("Cancelled. Nothing was changed.");
    throw new Exit("", 130);
  };
  return {
    async select(message: string, options: Option[], initialValue?: string) {
      return orCancel(await p.select({ message, options, initialValue }));
    },
    /** A list filtered by typing. Matches names and hints. */
    async search(message: string, options: Option[]) {
      return orCancel(
        await p.autocomplete({
          message,
          options,
          maxItems: 10,
          placeholder: "Type to search",
        }),
      );
    },
    /**
     * Like search, but Tab selects any number of tasks, at least one. The
     * selection is kept while searching for more.
     */
    async searchMany(
      message: string,
      options: Option[],
      initialValues?: string[],
    ) {
      return orCancel(
        await p.autocompleteMultiselect({
          message,
          options,
          initialValues,
          maxItems: 10,
          placeholder: "Type to search",
          required: true,
        }),
      );
    },
    async text(message: string, what: string, initialValue?: string) {
      const typed = await p.text({
        message,
        initialValue,
        validate: (v) => (v?.trim() ? undefined : `${what} can't be empty`),
      });
      return orCancel(typed).trim();
    },
    /** Free text checked by `check`, which returns an error message or undefined. */
    async input(
      message: string,
      check: (value: string) => string | undefined,
      opts: { initialValue?: string; placeholder?: string } = {},
    ) {
      return orCancel(
        await p.text({ message, ...opts, validate: (v) => check(v ?? "") }),
      ).trim();
    },
    async confirm(message: string, initialValue = false) {
      return orCancel(await p.confirm({ message, initialValue }));
    },
    info(message: string) {
      p.log.info(message);
    },
    warn(message: string) {
      p.log.warn(message);
    },
    close(lines: string[]) {
      p.outro(lines.join("\n   "));
    },
  };
}

/** Picks a project, most recent first. `current` (or else the most recent) is preselected. */
export async function chooseProject(
  menu: Menu,
  projects: string[],
  current?: string,
): Promise<string> {
  if (projects.length) {
    // Values are indexes, so no project name can clash with "New project…".
    // The most recent project comes first, which preselects it.
    const at = current === undefined ? -1 : projects.indexOf(current);
    const choice = await menu.select(
      "Project",
      [
        ...projects.map((label, i) => ({ value: String(i), label })),
        { value: "new", label: "New project…" },
      ],
      at >= 0 ? String(at) : undefined,
    );
    if (choice !== "new") return projects[Number(choice)]!;
  }
  return menu.text("Project name", "Project");
}

/** Asks for a billable rate, with `current` prefilled. Left empty, the task has none. */
export async function askRate(
  menu: Menu,
  current?: Rate,
): Promise<Rate | undefined> {
  const problem = (v: string) => {
    const rate = v.trim() ? parseRate(v) : undefined;
    return typeof rate === "string" ? rate : undefined;
  };
  const typed = await menu.input(
    `Billable rate (${RATE_HINT}, or empty for none)`,
    problem,
    {
      initialValue: current && formatRate(current),
      placeholder: "none",
    },
  );
  return typed ? (parseRate(typed) as Rate) : undefined; // checked above
}
