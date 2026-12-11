# TinyTime (`tt`)

A personal time-tracking CLI. Design and build order: [PLAN.md](PLAN.md).

**Status:** Phases 1 to 5 are built: `tt` tracks time with `start`, `pause`, `resume`, `stop`, and `status`, fixes mistakes with `edit`, and adds up time with `report`. Syncing between computers comes next. CI checks Linux, macOS, and Windows on every push. See [TESTING.md](TESTING.md) for the cross-OS test plan.

## Use

| Command | Behavior |
|---|---|
| `tt start` | Clone one of the 5 most recent tasks, or type a new name and choose a project. Pauses the running task. |
| `tt pause` | Stop the clock; the task stays in progress |
| `tt resume` | Continue a paused task. Shows a list if there are several. |
| `tt stop` | Stop the clock and mark the task done. With no timer running, choose a paused task to mark done. |
| `tt status` | Show the current task and its total time |
| `tt edit` | Choose a task, then rename it, change its project or status, change, add, or delete its sessions, or delete it. Times are typed in local time, with or without a date: `2:30 PM`, `2pm`, or `2026-12-10 2:30 PM`. Without AM or PM, a time is read as 24-hour (`14:30`). Nothing is saved until "Save changes". |
| `tt report` | Show time per task and per project. Asks for the first and last day, both prefilled with today. Clear the first to start from the first entry. |
| `tt report --from 2026-10-01 --to 2026-12-31` | The same without asking. Both days are included. Without `--to` it ends today; without `--from` it starts at the first entry. |
| `tt report --combined` | Add tasks with the same name and project together. Works with or without dates. Otherwise each task has its own line. |

Times of day are always shown with AM or PM. Durations are shown as hours and minutes, so `1:30` is an hour and a half.

`tt help` (or `--help`, `-h`, or just `tt`) lists every command. `tt version` (or `--version`, `-v`) prints the version.

Until Phase 6 adds setup, data is stored in a local folder, in a file named after the computer. `tt doctor` prints its location:

| OS | Folder |
|---|---|
| Linux | `~/.local/share/tinytime` (or `$XDG_DATA_HOME/tinytime`) |
| macOS | `~/Library/Application Support/tinytime/data` |
| Windows | `%LOCALAPPDATA%\tinytime\data` |

Set `TT_DATA_DIR` to use another folder, for example to try things out without touching your real data.

## Develop

```sh
bun install
bun run dev            # run from source (same as: bun src/index.ts)
bun run test           # unit + end-to-end tests
bun run typecheck
```

All work happens directly on `main`, with no branches or pull requests. If CI fails after a push, fix it forward with another commit.

## Build

```sh
bun run build          # this machine -> dist/tt[.exe]
bun run build:all      # every OS/arch -> dist/tt-<os>-<arch>[.exe]
bun run build:supported  # only Linux x64, macOS arm64, Windows x64 (what CI ships)
TT_BIN=./dist/tt bun test   # run the end-to-end tests against a compiled binary
```

## Layout

| Path | Contents |
|---|---|
| `src/index.ts` | Entry point, `prompt`, `doctor`, and `bench` |
| `src/commands.ts` | The tracking commands and their menus |
| `src/edit.ts` | `tt edit` and its menus |
| `src/report.ts` | `tt report`: its form, date ranges, totals, and output |
| `src/ui.ts` | Shared menu wrapper, output, and saving |
| `src/time.ts` | Showing and parsing local times and dates |
| `src/tasks.ts` | Task model: merging, time calculations, and timer rules (pure functions) |
| `src/store.ts` | Reading and appending the JSONL files |
| `src/cli.ts` | Argument parsing and small pure helpers (no heavy imports) |
| `scripts/build.ts` | `bun build --compile` wrapper for all targets |
| `test/` | Unit tests and end-to-end tests (PTY-driven menu tests on Linux/macOS) |
| `.github/workflows/compat.yml` | CI on Linux, macOS and Windows (see PLAN.md, Phase 2) |
| `scripts/ci/` | Checks used by CI: smoke tests, `tt prompt` per shell, macOS signing. They also run locally. |

## CI

Every push and pull request runs `compat`. It has three stages:

- **build:** type check, tests, and cross-compiling the 3 supported executables on Linux.
- **native:** tests and a native build on each OS.
- **shipped:** tests of the executable built on Linux, on each OS, as it would ship.

The job summaries show the macOS signing result, the shell glyph checks and `tt bench 50` timings.
