# TinyTime (`tt`)

A personal time-tracking CLI. Design and build order: [PLAN.md](PLAN.md).

**Status:** The MVP (Phases 1 to 6) is built. `tt` tracks time with `start`, `pause`, `resume`, `stop`, and `status`, fixes mistakes with `edit`, and adds up time and billable amounts with `report`. It shares its data between computers through Dropbox and shows the running task in the shell prompt. `--at` and `--ago` fix forgotten timers. CI checks Linux and Windows on every push. The macOS checks run [only when started by hand](#macos-checks), because of a lack of macOS runner availability. See [TESTING.md](TESTING.md) for the cross-OS test plan; section 9 has the hands-on checks for Phase 6.

## Install

Get the executable for each computer from the [latest release](https://github.com/lastnamevega/tinytime/releases/latest), or build it yourself (see [Build](#build)):

```sh
gh release download -R lastnamevega/tinytime --clobber -p tt-windows-x64.exe   # or tt-linux-x64, tt-darwin-arm64
```

Then put it on the PATH as `tt` (or `tt.exe`).

**Linux:**

```sh
install -m 755 tt-linux-x64 ~/.local/bin/tt
```

**macOS (Apple Silicon):**

Releases include a macOS executable, but it isn't tested on macOS before it's published, because of a lack of macOS runner availability (see [macOS checks](#macos-checks)).

```sh
mkdir -p ~/.local/bin && install -m 755 tt-darwin-arm64 ~/.local/bin/tt
xattr -d com.apple.quarantine ~/.local/bin/tt   # only if it came through a browser and macOS blocks it
```

If `~/.local/bin` isn't on PATH: in fish, run `fish_add_path ~/.local/bin`; in bash, add `export PATH="$HOME/.local/bin:$PATH"` to `~/.bashrc`.

**Windows (PowerShell):**

```powershell
$dir = "$env:LOCALAPPDATA\Programs\tt"
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item .\tt-windows-x64.exe "$dir\tt.exe"
Unblock-File "$dir\tt.exe"
# Once: add the folder to your user PATH, then open a new terminal.
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";$dir", "User")
```

To update `tt` later, copy the new executable over the old one. The settings and data stay where they are.

## Set up

The first command that needs your data asks two questions. To change the answers later, run `tt setup`.

1. **The synced folder**, which every computer must share, such as `~/Dropbox/tinytime`. If Dropbox is installed, its folder is suggested. `~` works, and so do paths pasted with quotes. The folder is created if needed, but its parent must already exist, so a typo doesn't create a new folder tree.
2. **A name for this computer**, different on each one, such as `laptop`. This computer writes only to `<name>.jsonl` in the synced folder. Setup lists the names other computers already use. Choosing one of them asks for confirmation: say Yes only if it's this computer, for example after a reinstall.

If you tracked time before setup existed, setup offers to copy those tasks into the synced folder. It offers only while this computer has no file there yet. The old folder isn't changed: `%LOCALAPPDATA%\tinytime\data`, `~/.local/share/tinytime`, or `~/Library/Application Support/tinytime/data`. Once `tt report` shows the copied tasks, you can delete it.

`tt setup --folder PATH --name NAME` does the same without asking, for scripts. It doesn't copy old tasks; it only says if there are any.

The settings are kept on each computer, outside the synced folder. `tt doctor` shows the `config file` and `data file`.

| OS      | Settings file                                                  |
| ------- | -------------------------------------------------------------- |
| Linux   | `~/.config/tinytime/config.json` (or under `$XDG_CONFIG_HOME`) |
| macOS   | `~/Library/Application Support/tinytime/config.json`           |
| Windows | `%LOCALAPPDATA%\tinytime\config.json`                          |

**Dropbox:** make the folder available offline on every computer, and check that your Dropbox plan's device limit covers them all. A change reaches the other computers once Dropbox has synced it, usually within seconds.

To try things out without touching your real data, set `TT_DATA_DIR` to another folder in one terminal (see [TESTING.md](TESTING.md#use-a-scratch-data-folder)). `TT_CONFIG_DIR` does the same for the settings folder.

## Use

| Command                                       | Behavior                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tt start`                                    | Clone one of the 5 most recent tasks, or type a new name, choose a project, and optionally give a [billable rate](#billable-rates). Pauses the running task.                                                                                                                                                                    |
| `tt pause`                                    | Stop the clock; the task stays in progress                                                                                                                                                                                                                                                                                      |
| `tt resume`                                   | Continue a paused task. Shows a list if there are several.                                                                                                                                                                                                                                                                      |
| `tt stop`                                     | Stop the clock and mark the task done. With no timer running, choose a paused task to mark done.                                                                                                                                                                                                                                |
| `tt start --at 9:15`, `tt stop --ago 20m`     | For forgotten timers: `start`, `pause`, `resume`, and `stop` can take effect at an earlier time. See below.                                                                                                                                                                                                                     |
| `tt status`                                   | Show the current task, its total time, and its billable amount, if it has a rate                                                                                                                                                                                                                                                |
| `tt edit`                                     | Choose a task, then rename it, change its project, billable rate, or status, change, add, or delete its sessions, or delete it. Times are typed in local time, with or without a date: `2:30 PM`, `2pm`, or `2026-12-10 2:30 PM`. Without AM or PM, a time is read as 24-hour (`14:30`). Nothing is saved until "Save changes". |
| `tt edit --bulk`                              | The same for 2 or more tasks at once, except their times (see [Several tasks at once](#several-tasks-at-once))                                                                                                                                                                                                                  |
| `tt report`                                   | Show time and billable amounts per task and per project. Asks for the first and last day, both prefilled with today. Clear the first to start from the first entry.                                                                                                                                                             |
| `tt report --from 2026-10-01 --to 2026-12-31` | The same without asking. Both days are included. Without `--to` it ends today; without `--from` it starts at the first entry.                                                                                                                                                                                                   |
| `tt report --combined`                        | Add tasks with the same name and project together. Works with or without dates. Otherwise each task has its own line.                                                                                                                                                                                                           |
| `tt setup`                                    | Change the synced folder or this computer's name (see [Set up](#set-up))                                                                                                                                                                                                                                                        |
| `tt prompt`, `tt init SHELL`                  | Show the running task in the shell prompt (see [Prompt](#prompt))                                                                                                                                                                                                                                                               |

Times of day are always shown with AM or PM. Durations are rounded to the nearest second and shown as hours, minutes, and seconds, so `1:30:00` is an hour and a half. The exception is `tt prompt`, which leaves off the seconds.

`tt help` (or `--help`, `-h`, or just `tt`) lists every command. `tt version` (or `--version`, `-v`) prints the version.

### Billable rates

A task can have a rate, in US dollars. `tt start` asks for one when you create a new task; press Enter to skip it. To add, change, or remove a rate later, use `tt edit` → "Change billable rate", and clear the box to remove it.

| Rate   | Typed as                                        | Amount                                                    |
| ------ | ----------------------------------------------- | --------------------------------------------------------- |
| Hourly | `85/hr`, `$85.50/h`, `85 per hour`, `85 hourly` | The rate times the task's exact time, to the nearest cent |
| Flat   | `500 flat`, `$1,500.00 flat`                    | The rate, however long the task takes                     |

A clone gets the same rate as the task it was cloned from, and a flat rate is charged again for the clone, because it's a new task.

`tt status`, like the other commands that print a task, adds the amount so far:

```
▶ Login · Website · 1:30:00 · $127.50 ($85.00/hr)
▶ Redesign · Website · 12:00:00 · $500.00 flat
```

`tt report` adds an amount column for tasks, projects, and the total, if any task in the report has a rate. Tasks without one count as nothing:

```
Report: 2026-12-01 to 2026-12-31

14:15:00  $627.50  Website
├─ 12:00:00  $500.00  Redesign ($500.00 flat)
├─  1:30:00  $127.50  Login ($85.00/hr)
└─  0:45:00           Meeting

14:15:00  $627.50  Total
```

- An hourly rate bills only the time inside the report's dates.
- A flat rate counts once, in a report that includes the day the task started, so monthly reports never bill it twice. In a later report, the task's amount is $0.00 and it says when the rate was counted: `($500.00 flat, counted on 2026-11-28)`.
- An hourly amount is the time shown on its line, rounded to the nearest second, times its rate, then rounded to the nearest cent. You can check a line by hand: $85.00/hr for `1:30:40` is $128.44. The same goes for a `--combined` line, which lists every rate among its tasks and prices the time at each rate separately.
- Project and total lines add up the lines below them, both time and amount, so they always add up exactly. Because each line is rounded to the cent, a project or total amount can differ by up to half a cent per line from its time times the rate. For the same reason, a report's total can differ by a few cents with and without `--combined`.

### Several tasks at once

`tt edit --bulk` makes the same changes to 2 or more tasks, or deletes them. Type to search, and press Tab to select a task; Space works too, after moving with ↑ or ↓. Selected tasks stay selected while you search for others. Press Enter once all of them are selected.

| Change               | What it does to the selected tasks                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Rename               | Gives them all the same name                                                                                               |
| Change project       | Moves them all to one project                                                                                              |
| Change status        | Marks them all as done, which stops the timer if it's running on one of them, or all as in progress, which never starts it |
| Change billable rate | Sets one rate for all, or removes the rate from all. A flat rate is charged for each task, not shared between them.        |
| Delete these tasks…  | Deletes them all, after asking                                                                                             |

- Whatever you don't change stays as it is on each task. To take back a choice before saving, choose "Each keeps its own", or for the name, clear the box.
- Times can't be changed in bulk, because only one task should be tracking time at any moment. Use `tt edit` for each task instead.
- Nothing is saved until "Save changes", and then either every task is saved or none are. If one of them changed meanwhile, for example on another computer, `tt` names it and saves nothing.

In the web app, tick the tasks in the Edit tab.

### Forgotten timers: `--at` and `--ago`

Without these options, `start`, `pause`, `resume`, and `stop` take effect now.

| Option           | Meaning                                                                                                                                | Examples                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `--at TIME`      | At that time today, or on the given day. Same formats as `tt edit`: without AM or PM, a time is 24-hour, so `--at 2:30` means 2:30 AM. | `--at 9:15`, `--at 9:15 AM`, `--at 2pm`, `--at 14:30`, `--at 2026-12-10 4:45 PM` |
| `--ago DURATION` | That long before now                                                                                                                   | `--ago 20m`, `--ago 1h`, `--ago 1h30m`, `--ago 1:30`                             |

No quotes are needed: everything after `--at` up to the next option is the time. The output ends with `as of <time>`, so you can check that it was read as you meant.

- `tt start --at 9:15` starts the new task at 9:15. If another task was running, it's paused at 9:15.
- `tt pause --ago 20m` and `tt stop --ago 20m` end the running session 20 minutes ago.
- `tt resume --at 1pm` adds a session from 1 PM and pauses the running task at 1 PM.

`tt` refuses these times, and changes nothing:

- a time in the future
- a time before the running session started
- for `resume`, a time before the task was last paused

`tt stop --at` with no timer running is refused too. To mark a paused task done, use `tt stop` on its own. For anything else, such as moving the start of a session that's already running, use `tt edit`.

### Prompt

`tt prompt` prints the running task and its total time, such as `▶ ABC-123 Fix login redirect 1:23`, without a newline.

- It prints nothing if no timer is running or tt isn't set up. When you run `tt prompt` yourself in a terminal, it also says why on stderr, such as "no timer is running" or "tt isn't set up", and what to do. A shell prompt never shows that message.
- It prints `tt?` if something is wrong; `tt status` shows what.
- Names longer than 40 characters are cut.
- If two computers each left a timer running, it shows the newest one and `+1`.

The time updates whenever the prompt is drawn, for example after pressing Enter, not every second.

`tt init SHELL` prints the code that adds `tt prompt` to a shell's prompt. Add one line to the end of the shell's startup file, so it wraps the final prompt. Your existing prompt stays as it is, and adding the line twice does no harm.

| Shell                | Startup file                                                         | Line to add                                               | Where the task appears                      |
| -------------------- | -------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------- |
| fish                 | `~/.config/fish/config.fish`                                         | `tt init fish \| source`                                  | Right prompt, before anything already there |
| bash                 | `~/.bashrc`                                                          | `eval "$(tt init bash)"`                                  | Start of the prompt                         |
| PowerShell 7 and 5.1 | `$PROFILE` (`notepad $PROFILE`; create the file if it doesn't exist) | ``Invoke-Expression ((& tt init powershell) -join "`n")`` | Start of the prompt                         |

**Windows PowerShell 5.1 blocks profiles by default.** If a new terminal says the profile "cannot be loaded because running scripts is disabled on this system", allow local scripts for your user, once. No administrator rights are needed, and `Undefined` instead of `RemoteSigned` undoes it:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

PowerShell 7 allows local scripts by default, but its `$PROFILE` is a different file (`Documents\PowerShell\…` rather than `Documents\WindowsPowerShell\…`). If you use both, add the line to each: run `notepad $PROFILE` in each one.

Open a new terminal to see it. The PowerShell code reads `tt prompt` as UTF-8 whatever the console's code page, so ▶ shows correctly; you don't need to change `[Console]::OutputEncoding`. Updating `tt` updates this code too, from the next new terminal.

To remove it, delete the line and open a new terminal. To turn it off in an open PowerShell window without closing it, run:

```powershell
Set-Item Function:\global:prompt -Value $function:__ttOriginalPrompt; Remove-Item Function:\__ttOriginalPrompt
```

In bash, `PS1=${PS1//'$(__tt_prompt)'/}` does the same; in fish, `functions -e fish_right_prompt; functions -c _tt_original_right_prompt fish_right_prompt; functions -e _tt_original_right_prompt`.

With a prompt tool such as Starship or Oh My Posh, call `tt prompt` from one of its custom segments instead.

## Web app

`tt web` serves TinyTime in the browser at <http://127.0.0.1:4321> (`--port N` or `PORT` to change it; `--port 0` picks a free one). The web app is built into the `tt` executable and runs inside the `tt web` process: it's up while `tt web` runs, and stopping it (Ctrl+C, closing the terminal, or killing the process) stops the web app. It does everything `tt` does, on the same settings and data, so the two can be used side by side:

| Tab    | `tt` commands                                                                                                                                                                                                                     |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Track  | `status`, `start`, `pause`, `resume`, `stop`, with `--at` and `--ago`                                                                                                                                                             |
| Edit   | `edit`: rename, change the project, billable rate, status, or sessions, or delete a task. Tick 2 or more tasks to change all but their sessions, or delete them, together (`edit --bulk`). Nothing is saved until "Save changes". |
| Report | `report`, with the first and last day and "combined"                                                                                                                                                                              |
| Setup  | `setup`. Before setup, Track, Edit, and Report show it first, like `tt`'s first run.                                                                                                                                              |
| Prompt | `prompt`, and the `init` code for each shell                                                                                                                                                                                      |
| Doctor | `doctor` and `bench`, for the computer the server runs on                                                                                                                                                                         |
| Help   | `version` and `help`                                                                                                                                                                                                              |

The server reads and writes with `tt`'s own code, so the rules, output, and messages are the same. It listens only on this computer and only accepts requests from its own page. Times are read in the server's time zone, like `tt` reads them in the terminal's; if the browser's zone is different, the page says so. `TT_CONFIG_DIR` and `TT_DATA_DIR` work as they do for `tt`.

## Develop

```sh
bun install
bun run dev            # run from source (same as: bun src/index.ts)
bun run web            # the web app, reloading on changes (same as: bun src/index.ts web)
bun run test           # unit + end-to-end tests
bun run typecheck
bun lint --fix         # fix lint problems, and list the ones left
bun fmt                # format everything, including the documentation
```

Before every commit, run `bun lint --fix`, `bun fmt`, `bun run typecheck`, and `bun run test`, in that order: lint fixes can need reformatting. CI runs the type check and the tests, but doesn't check linting or formatting.

All work happens directly on `main`, with no branches or pull requests. If CI fails after a push, fix it forward with another commit.

## Build

```sh
bun run build          # this machine -> dist/tt[.exe], the CLI and the web app in one executable
bun run build:all      # every OS/arch -> dist/tt-<os>-<arch>[.exe]
bun run build:supported  # only Linux x64, macOS arm64, Windows x64 (what CI ships)
TT_BIN=./dist/tt bun test   # run the end-to-end tests against a compiled binary
```

## Layout

| Path                           | Contents                                                                                                                                                                      |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                 | Entry point and `prompt`                                                                                                                                                      |
| `src/diagnostics.ts`           | `doctor` and `bench`, and how to re-run this same `tt` (compiled or from source)                                                                                              |
| `src/commands.ts`              | The tracking commands and their menus, `--at` and `--ago`, and first-run setup                                                                                                |
| `src/setup.ts`                 | `tt setup`: the synced folder, the computer name, and copying old data                                                                                                        |
| `src/config.ts`                | The local settings file, and where the data is                                                                                                                                |
| `src/prompt.ts`                | `tt prompt`                                                                                                                                                                   |
| `src/shells.ts`                | `tt init`: the prompt setup for fish, bash, and PowerShell                                                                                                                    |
| `src/edit.ts`                  | `tt edit` and `tt edit --bulk`, and their menus                                                                                                                               |
| `src/editing.ts`               | The pure parts of `tt edit` (task lists, summaries of several tasks, reading typed times), shared with the web app                                                            |
| `src/report.ts`                | `tt report`: its form, date ranges, totals, and output                                                                                                                        |
| `src/ui.ts`                    | Shared menu wrapper, output, and saving                                                                                                                                       |
| `src/time.ts`                  | Showing and parsing local times, dates, and durations                                                                                                                         |
| `src/billing.ts`               | Billable rates and amounts: parsing, showing, and calculating them                                                                                                            |
| `src/tasks.ts`                 | Task model: merging, time calculations, and timer rules (pure functions)                                                                                                      |
| `src/store.ts`                 | Reading and appending the JSONL files                                                                                                                                         |
| `src/cli.ts`                   | Argument parsing and small pure helpers (no heavy imports)                                                                                                                    |
| `src/web/`                     | The web app: `server.ts` (`tt web`: Bun.serve), `routes.ts` and `api.ts` (the JSON API), and the page (`index.html`, `app.ts`, `style.css`)                                   |
| `scripts/build.ts`             | `bun build --compile` wrapper for all targets                                                                                                                                 |
| `test/`                        | Unit tests and end-to-end tests (PTY-driven menu tests on Linux/macOS)                                                                                                        |
| `.github/workflows/compat.yml` | CI on Linux and Windows, and releases (see PLAN.md, Phase 2)                                                                                                                  |
| `.github/workflows/macos.yml`  | The macOS checks, run only by hand (see [macOS checks](#macos-checks))                                                                                                        |
| `scripts/ci/`                  | Checks used by CI: smoke tests, `tt prompt` and `tt init` per shell, macOS signing, and test data for them. They also run locally and never touch your real data or settings. |

## CI

Every push and pull request runs `compat`. It has three stages of checks, and on `main` a release after them:

- **build:** type check, tests, and cross-compiling the 3 supported executables on Linux.
- **native:** tests and a native build on Linux and on Windows.
- **shipped:** tests of the executables built on Linux, as they would ship, on Linux and on Windows.
- **release:** on a push to `main`, if everything above passed, publishes those same executables, including the untested macOS one (see [Releases](#releases)).

The job summaries show the shell checks for `tt prompt` and `tt init`, and `tt bench 50` timings with a few years' worth of data.

### macOS checks

**The macOS checks don't run automatically, because of a lack of macOS runner availability.** On GitHub Actions' free plan, macOS jobs often wait a very long time for a runner or time out, which held up CI and every release. So they have their own workflow, `macos`, which runs only when you start it, from the repository's Actions tab or with:

```sh
gh workflow run macos.yml --ref main      # or a release's tag, such as --ref v1.2.3
```

- It cross-compiles the macOS executable on Linux, then runs the native and shipped checks on macOS. Its job summaries also show the macOS signing result.
- Its result doesn't affect `compat` or releases. A release's macOS executable is published untested.
- Given a release's tag, it tests a new build of that release's commit, not the published file. That build reports the version in `package.json`, which can be lower than the release's. Tags from before this workflow existed can't be used.
- Run it after changes that could behave differently on macOS, such as to menus, paths, shell setup, the build, or the Bun version, and before installing a release on a Mac.
- Starting it again on the same branch or tag cancels the earlier run.

## Releases

Each push to `main` that passes `compat` becomes a GitHub release, tagged `vX.Y.Z`. That doesn't include the [macOS checks](#macos-checks). Versions follow [semantic versioning](https://semver.org):

| The change                                              | Version                                                     | What to do before committing                |
| ------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------- |
| A fix, or anything else compatible that adds no feature | Patch: 0.2.0 → 0.2.1                                        | Nothing                                     |
| A new feature                                           | Minor: 0.2.1 → 0.3.0                                        | `bun pm version minor --no-git-tag-version` |
| A breaking change                                       | Major: 0.3.0 → 1.0.0 (while below 1.0.0, a minor is enough) | `bun pm version major --no-git-tag-version` |

- The release uses the version in `package.json` if it's higher than the newest release tag. Otherwise it adds one to that tag's patch number.
- CI never commits, so `package.json` holds the last version set by hand. `tt version` shows that when run from source or built locally. Released executables show their release's version.
- A push that fails CI isn't released and uses up no version. The next one that passes includes its commits.
- CI runs once per push, on its newest commit. Push commits one at a time for a release of each.
- Runs on `main` take turns, so releases come out in order. Re-running a commit that's already in a release doesn't release it again.
- Don't push `v` tags by hand. CI creates them.
