# TinyTime: Design and Implementation Plan

TinyTime is a personal time-tracking CLI that replaces Toggl for one user. The executable is `tt`.

**Status:** Phases 1 and 2 are done. CI passed on Linux, Windows, and macOS, so TinyTime stays on Bun. The macOS checks have since become manual, because of a lack of macOS runner availability (see Phase 2). Phases 3 to 6 are built and need real use, which completes the MVP once checked. `--at` and `--ago`, the first item after the MVP, are built too.

## Goals

- Make starting a task fast: clone a recent one or type a name, with the project and date filled in.
- Update task status automatically when pausing or stopping.
- Make forgotten or wrong timestamps easy to fix.
- Show time per task and per project for any date range.
- Work offline on Linux, Windows, and macOS, with data shared between computers.
- Stay small enough for one person to maintain easily.

**Not included:** accounts, multiple users, a server, sending invoices, tags, or importing Toggl history.

## Stack

| Piece                | Choice                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| Language and runtime | TypeScript on Bun                                                                               |
| Distribution         | One compiled executable per OS (`bun build --compile`), built on Linux                          |
| Supported platforms  | Linux x64, Windows 11 x64, macOS on Apple Silicon (arm64)                                       |
| CI                   | GitHub Actions in a public GitHub repository: automatic for Linux and Windows, manual for macOS |
| Interactive menus    | `@clack/prompts`                                                                                |
| Tests                | `bun test`                                                                                      |
| Storage              | Append-only JSONL files in a Dropbox folder                                                     |

Go is the fallback if phases 1 and 2 show that Bun executables don't work well enough.

## Commands

| Command     | Behavior                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tt start`  | Shows the 5 most recent tasks to clone, or accepts a new name. Preselects the most recent project, then starts the timer.                                                            |
| `tt pause`  | Stops the clock and sets the task to in progress.                                                                                                                                    |
| `tt resume` | Continues a paused task.                                                                                                                                                             |
| `tt stop`   | Stops the clock and sets the task to done.                                                                                                                                           |
| `tt status` | Shows the current task, its elapsed time, and its billable amount.                                                                                                                   |
| `tt edit`   | Changes a task's name, project, billable rate, status, or session timestamps, or deletes a mistake. With `--bulk`, does the same for 2 or more tasks at once, except the timestamps. |
| `tt report` | Shows time and billable amounts per task and per project for a date range.                                                                                                           |
| `tt prompt` | Prints the current task and elapsed time for use in a shell prompt.                                                                                                                  |

The first run asks for the synced folder and a unique name for the computer. These settings are stored locally, outside the synced folder.

### Rules

- Only one timer runs at a time. Starting or resuming a task pauses the one that's running.
- Cloning creates a **new task** with the same name and project. Resuming continues the **original task**.
- A task's date comes from its session start times, so it never needs to be entered.
- If no timer is running, `tt stop` offers the paused tasks, so one can be marked done without resuming it.
- If several tasks are paused, `tt resume` shows a list, most recent first.

### Reports

| Command                                       | Dates covered                                           |
| --------------------------------------------- | ------------------------------------------------------- |
| `tt report`                                   | Asks for start and end dates, both prefilled with today |
| `tt report --from 2026-10-01 --to 2026-12-31` | Exactly those dates                                     |
| `tt report --from 2026-01-01`                 | That date through today                                 |
| `tt report --to 2026-12-31`                   | First entry through that date                           |

- Both the first and last day are included.
- Clearing the start date in the interactive form reports from the first entry.
- Every report prints its exact date range at the top.
- Sessions that cross either end of the range count only the part inside it.
- A running timer counts time up to now, and its task is marked as running.

## Data

A **task** has a name, project, status, and one or more **sessions**, and optionally a billable **rate**. Each session has a start time and an end time; a running session has no end time. Pausing ends the current session, and resuming adds a new one.

Example record (one line in the file, expanded here for readability):

```json
{
  "id": "a unique ID",
  "name": "ABC-123 Fix login redirect",
  "project": "Website",
  "status": "in_progress",
  "sessions": [
    { "start": "2026-12-10T14:00:00Z", "end": "2026-12-10T15:30:00Z" },
    { "start": "2026-12-10T16:00:00Z", "end": null }
  ],
  "updatedAt": "2026-12-10T16:00:00Z",
  "deleted": false
}
```

A billable task also has a `rate`, in whole cents of US dollars, such as `"rate": { "type": "hourly", "cents": 8500 }` or `"rate": { "type": "flat", "cents": 50000 }`. Tasks without a rate leave it out, so older records stay valid and older versions of `tt` keep the rate when they change a task.

Times are stored in UTC. They are displayed and entered in local time, always displayed with AM or PM and never in 24-hour format, and report days use local midnight.

### Sync

- Each computer writes only to its own file, such as `linux-desktop.jsonl`, and reads all of them. No file ever has two writers, which avoids Dropbox conflicts.
- Every change appends a full copy of the task. The copy with the newest `updatedAt` wins.
- Deleting a task appends a copy marked `deleted`.
- An incomplete last line is ignored when reading, in case a file is only partly written.

**Known limits**

- If the same task is edited on two computers before they sync, the later edit wins. The earlier one remains in the log.
- Choosing the newest copy relies on the computers' clocks being roughly correct.
- If a timer is left running on one computer, another computer knows about it only after Dropbox syncs.

**Dropbox setup:** keep the folder available offline on every computer, and check that the account's device limit covers them all.

## Build order

### Phase 1: Test the risky parts

Build a trivial executable with one menu and run it on all three OSes.

**Done when:**

- It runs on Linux, Windows, and macOS. macOS may need local signing.
- Menus work in fish, bash, and PowerShell.
- Startup is fast enough that calling it from a prompt causes no noticeable delay.

If any of these can't be solved reasonably, switch to Go before continuing.

**Results so far:** Linux passes the automated tests, with a `tt prompt` startup of about 9 ms median. Windows 11 passed the main manual checks in [TESTING.md](TESTING.md). In PowerShell 5.1, startup was 12–13 ms for both median and p95, and the ▶ glyph needed no encoding fix. There's no Mac available for hands-on testing, so Phase 2 covers macOS in CI.

### Phase 2: Repository and CI

Put the project in a public GitHub repository. Add two GitHub Actions workflows: `.github/workflows/compat.yml` checks Linux and Windows, and `.github/workflows/macos.yml` checks macOS. Standard GitHub-hosted runners are free with no minute limit in public repositories, macOS included.

**Changed after Phase 2: macOS checks are manual, because of a lack of macOS runner availability.** They were originally part of `compat`. On the free plan, though, macOS jobs often wait a very long time for a runner or time out, which held up CI and every release. `macos` now runs only when started by hand, and releases don't wait for it.

Workflow outline:

1. **Build (Linux x64):** type check, unit tests, then cross-compile the three supported executables. Upload them as workflow artifacts.
2. **Native tests (`ubuntu-latest` and `windows-latest` in `compat`, `macos-latest` in `macos`):** `bun test` from source, a native `bun run build`, then the end-to-end tests again against that build.
3. **Shipped-executable tests (same runners; `macos` does its own cross-compile on Linux first):** download the executable built on Linux in step 1 and test it as it would be shipped:
   - smoke checks, plus the end-to-end tests with `TT_BIN`, including the PTY menu tests on Linux and macOS;
   - on macOS, `codesign --verify`, and whether the file runs as is or needs `codesign --sign -`;
   - `tt prompt` from fish, bash, and PowerShell 7, plus Windows PowerShell 5.1 on Windows, with the output checked for the ▶ glyph (catches encoding problems);
   - `tt bench 50` results in the job summary. Runner timings are noisy, so treat them as rough.

`compat` runs on every push and pull request, and can be started by hand. `macos` runs only when started by hand.

**What CI can't cover on macOS:** Gatekeeper's quarantine warning, how the menu looks in Terminal.app or iTerm2, resizing, and the prompt "feel" test. Hands-on testing on a Mac, when one is available, closes these gaps. None of them should decide Bun versus Go.

**Done when:**

- The workflows pass on all three platforms.
- The macOS signing question is answered and recorded in [TESTING.md](TESTING.md). If ad-hoc signing is needed, the build or install steps do it.
- macOS meets the Phase 1 criteria that CI can check: it runs, the PTY menu tests pass, and startup is fast. If it can't, switch to Go before continuing.

**Results:** All 7 jobs passed on the [first run](https://github.com/lastnamevega/tinytime/actions/runs/48666571319). The macOS executable built on Linux runs without signing, and the PTY menu tests and `tt prompt` glyph checks (bash 3.2, fish, PowerShell 7) pass. On the runners, `tt bench 50` median startup was 6.1 ms on Linux, 11.4 ms on macOS, and 17.8 ms on Windows. In both PowerShell 7 and Windows PowerShell 5.1, the ▶ glyph needed no encoding fix.

### Phase 3: Core tracking

Build storage, merging, and time calculations, then `start`, `pause`, `resume`, `stop`, and `status`. Use a local folder for data at this stage.

**Done when:** a full day's tasks can be tracked live, and tests cover merging, deletions, incomplete lines, multiple sessions, and the one-timer rule.

**Results:** Built, with tests for every item above. Still to do: track a real day with it. Details the plan left open:

- Data goes in a local per-user folder (see [README.md](README.md)), in a file named after the hostname. `TT_DATA_DIR` overrides the folder. Phase 6 replaces both with first-run setup.
- The clone list shows each name and project pair once and leaves out the running task. Cloning starts right away, without asking for the project or a confirmation.
- A change is always stamped later than the copy it replaces, so it isn't lost if another computer's clock is ahead.
- If syncing reveals two running timers, `tt stop` finishes the newest and pauses the other. `start`, `pause`, and `resume` pause both.
- An unreadable line that isn't the last one is skipped with a warning.
- `tt` with no command prints the help. The Phase 1 test menu is gone. `tt prompt` still prints a sample until Phase 6.

### Phase 4: Corrections

Build `edit`, including deletion. Reject sessions that end before they start.

**Done when:** any mistake can be fixed without opening the data files. **TinyTime can replace Toggl from here.**

**Results:** Built, with unit tests for the rules below and PTY tests for renaming, fixing an end time, adding a session, deleting, and cancelling. Still to do: fix some real mistakes with it (see [TESTING.md](TESTING.md), section 7). Details the plan left open:

- `tt edit` lists every task, most recent first. Typing filters by name, project, or date.
- Changes are collected and saved together with "Save changes". Ctrl+C or Esc at any point saves nothing.
- Times are typed in local time, as `2:30 PM` or `2026-12-10 2:30 PM`. `2pm` works too, and a time without AM or PM is read as 24-hour. A time without a date means the same day as the time being changed; for a new session, today for the start and the start's day for the end. A prefilled time left as it is keeps its seconds.
- A changed or added session is rejected if it ends before it starts, is in the future, overlaps another session of the same task, or uses a time skipped by a clock change. Overlapping another task is allowed, and noted after saving.
- A task's only session can't be deleted; delete the task instead. Deleting asks for confirmation. Earlier copies stay in the log, but there's no undelete command.
- Marking a running task done stops its timer, and setting an end on the running session pauses it. `edit` never starts a timer, so the one-timer rule still holds.
- If the task changes elsewhere while it's being edited, for example on another computer, nothing is saved and `tt edit` says so.

### Phase 5: Reports

Build `report` with the interactive form and the `--from` and `--to` options.

**Done when:** totals are correct per task and per project, with tests for inclusive dates, sessions crossing midnight, and daylight saving changes.

**Results:** Built, with unit tests for every item above and PTY tests for the form. Still to do: compare a real report with Toggl (see [TESTING.md](TESTING.md), section 8). Details the plan left open:

- Tasks branch off below their project, most time first.
- Every task has its own line. Tasks with the same name and project also show when they started, to tell them apart. `--combined`, or a question in the form (No by default), adds them together on one line instead, with the number of tasks.
- Each session's time is rounded to the nearest second, and totals add up those rounded times, so the lines always add up to a total. (Billed time and shown time are the same number, which matters for invoicing.)
- If two tasks overlap, each counts its full time.
- A task is marked as running only if its running session is inside the range.
- In the form, clearing the end date means today.
- A report that starts from the first entry shows that entry's date at the top.

### Phase 6: Multiple computers and prompt

Build first-run setup and `prompt`, move the data to Dropbox, and install `tt` on each computer. Add prompt integration for fish, bash, and PowerShell. The time updates when the prompt redraws, not every second.

**Done when:** a task logged on one computer appears in reports on the others, and the prompt works in all three shells. **This completes the MVP.**

**Results:** Built. Tests cover setup, two computers sharing a folder, `tt prompt`, and each shell's `tt init` code, from source and against the shipped executables in CI (on macOS, only when `macos` is run by hand). Still to do: set up the real computers with Dropbox and check sync and the prompt by hand (see [TESTING.md](TESTING.md), section 9). Details the plan left open:

- `tt setup` asks for the folder and the name, and runs by itself the first time a command needs data. `--folder` and `--name` skip the questions, so it also works without a terminal. Re-running it shows the current answers.
- If Dropbox's `info.json` can be found, `<Dropbox>/tinytime` is suggested. The folder's parent must exist, so a typo doesn't create a new folder tree.
- Names are lowercase letters, digits, `-` and `_`, prefilled from the hostname. A name another computer already uses in the folder must be confirmed, because two computers writing one file would cause Dropbox conflicts.
- The settings file is `config.json` in a local per-user folder (`%LOCALAPPDATA%` on Windows, not the roaming `%APPDATA%`, since the name must stay with the computer). `TT_CONFIG_DIR` overrides it, and `TT_DATA_DIR` still overrides the data folder.
- Setup offers to copy tasks from the folder used before Phase 6, if this computer has no file in the synced folder yet. It copies every record as is, so history and IDs are kept, and it leaves the old folder alone.
- `tt prompt` shows `▶ <name> <total time>`, like `tt status`. It's empty when nothing is running or before setup, shows `tt?` on an error rather than an error message, cuts names at 40 characters, and adds `+1` when two timers are running.
- `tt prompt` reads every file each time. Parsing and merging 5,000 tasks (1.1 MB) takes about 10 ms, so there's no cache. On the Windows 11 PC, `tt bench 50` with 5,000 tasks had a median of about 25 ms, and about 15 ms with little data, the same as Phase 1.
- `tt init fish|bash|powershell` prints code for the startup file, rather than tt editing it. Each wraps the existing prompt (fish: the right prompt), keeps the last exit status (`$LASTEXITCODE` in PowerShell), and does nothing if loaded twice.
- PowerShell decodes a program's output with `[Console]::OutputEncoding`, and a real Windows 11 terminal uses code page 437, so the first PowerShell version showed ▶ as `Γû╢`. The earlier checks missed it because their consoles were already UTF-8. (Phase 1's 5.1 test passed because `tt prompt` printed straight to the console, which isn't decoded.) The prompt function now switches to UTF-8 only while it runs `tt prompt`, as Starship does, then switches back. CI checks it under code pages 437 and 65001.

## After the MVP

In rough priority order:

1. ~~`--at` and `--ago` for forgotten timers, such as `tt start --at 9:15` or `tt stop --ago 20m`~~ **Built.** `start`, `pause`, `resume`, and `stop` take either. `--at` uses the same formats as `tt edit` (so `2:30` is 2:30 AM), and `--ago` takes `20m`, `1h`, `1h30m`, or `1:30`. A time in the future, before the running session started, or (for `resume`) before the task was last paused is refused. The output adds `as of <time>`. Moving the start of a running session is left to `tt edit`.
2. Warnings for timers that have run suspiciously long
3. Shell completions
4. CSV export
5. A local web view

**Billable rates, added after the MVP: built.** `tt start` asks for an optional rate when creating a task, and `tt edit` changes or removes it. Clones keep the rate. Details:

- Any output that describes a task (`tt status`, `pause`, `stop`, and so on) adds its amount. `tt prompt` doesn't, so money doesn't appear in every shell prompt.
- Sessions are stored to the millisecond, but every duration is rounded to the nearest second before it's shown or billed. Durations are shown as H:MM:SS, except in `tt prompt`, which has no amounts, updates only on a redraw, and leaves off the seconds. So a line's time and amount always agree.
- Money is kept in whole cents. Hourly amounts are rounded per line, and totals add up the rounded amounts, so the lines of a report add up to its totals, whether combined or not.
- Hourly rates bill the time inside the report's range, like sessions crossing its ends. A flat rate counts once, in a range with the day the task started, so reports for back-to-back periods never bill it twice. Other reports show $0.00 for it and the date it was counted.
- A rate has to say `/hr` or `flat`: a bare `85` is refused rather than guessed.

**Bulk editing, added after the MVP: built.** `tt edit --bulk`, and ticking tasks in the web app's Edit tab, change the name, project, billable rate, or status of 2 or more tasks, or delete them. Details:

- Session times are left out, because only one task should be tracking time at any moment. The web app's API refuses them too.
- It's an option rather than part of the `tt edit` list, so editing one task takes no extra keypresses.
- Every field starts as "Each keeps its own", so tasks with different values aren't made the same by accident. Removing the rates is its own choice, not an empty box, for the same reason.
- All the tasks are saved in one write, or none are if any of them changed or was deleted since it was listed. Tasks the changes make no difference to aren't written again.
- Marking tasks done stops a running timer at the moment of saving. As with `tt edit`, nothing here starts a timer.

Date shortcuts such as `--from monday` are worth adding if typing report dates gets tedious.
