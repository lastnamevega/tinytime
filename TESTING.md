# Phase 1 Test Plan: Bun executable on Linux, macOS, and Windows 11

> **Updated for Phase 3:** the Phase 1 test menu (`tt` or `tt menu`) was replaced by the real `tt start`. The steps below use `tt start`; the recorded results are from the Phase 1 menu, which used the same kinds of prompts.

This checks the three "Done when" items for Phase 1 in [PLAN.md](PLAN.md):

1. **Runs** on Linux, macOS, and Windows 11. macOS may need local signing.
2. **Menus work** in fish, bash, and PowerShell.
3. **Startup is fast** enough to call from a shell prompt.

If any item fails and the fix isn't reasonable, switch to Go (see "Go/no-go" at the end).

## Status

Supported platforms: **Linux x64, Windows 11 x64, and macOS on Apple Silicon (arm64)**.

| Platform | Status |
|---|---|
| Linux x64 | **Passed** the automated tests, from source and against the compiled file. `tt prompt` startup: 9.2 ms median, 12.6 ms p95. |
| Windows 11 x64 | **Passed** hands-on testing of the most important checks. In PowerShell 5.1, `tt prompt` startup was 12–13 ms for both median and p95. The ▶ glyph displayed correctly with no `OutputEncoding` fix. |
| macOS (Apple Silicon) | **Passed in CI** ([first run](https://github.com/lastnamevega/tinytime/actions/runs/48666571319)). The executable built on Linux runs as is, with no signing needed. The PTY menu tests and the `tt prompt` checks in bash 3.2, fish and PowerShell 7 passed. `tt bench 50` on the runner: 11.4 ms median, 23.0 ms p95. No Mac is available for hands-on testing, which is still worth doing when one is (see "macOS coverage in CI" below). |

### macOS coverage in CI (Phase 2)

The Phase 2 workflow (`.github/workflows/compat.yml`) runs the macOS executable built on Linux on a GitHub-hosted Apple Silicon runner. Here's how it maps to this plan:

| This plan | Covered in CI? |
|---|---|
| Section 1, macOS signing (`codesign --verify`, whether `codesign --sign -` is needed) | Yes |
| Section 1, Gatekeeper quarantine (`xattr`) | No. CI downloads aren't quarantined. Copying by USB or `scp` avoids it anyway. |
| S1–S5 smoke | Yes. S3's Unicode line is checked as text, not as rendered glyphs. |
| M1–M6 menu | Partly, through the PTY tests in `test/exe.test.ts`: M1, typing in M2, the preselected project in M3, M4, and Ctrl+C at the text prompts (M5). Backspace (M2), Ctrl+C at the lists (M5), and Esc (M6) aren't tested yet. |
| M7–M9 (terminal state afterwards, resize, narrow window) | No. Needs a real terminal app. |
| 4a `tt bench` | Yes, but runner timings are noisy, so treat them as rough |
| 4c feel test, P3 prompt alignment | No |
| P2 glyph encoding | Yes: CI checks `tt prompt` output from fish, bash, and PowerShell 7 |

macOS signing result:

- macOS signing: **not needed.** The `darwin-arm64` executable cross-compiled on Linux passes `codesign --verify` and runs as is on `macos-latest` ([run](https://github.com/lastnamevega/tinytime/actions/runs/48666571319)). Bun signs it ad hoc when it compiles. Neither the build nor the install needs a `codesign` step. Gatekeeper quarantine still applies to downloads from a browser (see section 1). CI re-checks this on every run and would sign the file and show a warning if that changed.

## What's being tested

These commands are used in the tests:

| Command | Purpose |
|---|---|
| `tt start` | Choose a recent task to clone or "New task…". A new task asks for a name, then a project (the most recent is preselected). **It saves data**, so set `TT_DATA_DIR` to a scratch folder for these tests. |
| `tt prompt` | Prints `▶ ABC-123 Fix login redirect 1:23` with no trailing newline. Used for the startup and encoding tests. |
| `tt bench [N]` | Runs `tt prompt` N times and prints min, median, p95, and max. |
| `tt doctor` | Shows the OS, shell, terminal, TTY, locale, time zone, config folder, and a Unicode test line. |
| `tt edit` | Fixes a task's name, project, status, or times, or deletes it. Used in section 7. **It saves data** too. |
| `tt report` | Shows time per task and per project for a date range. Used in section 8. |
| `tt version`, `--version`, `-v` | Prints the version |
| `tt help`, `--help`, `-h` | Prints the help. So does `tt` with no arguments. |

Exit codes: `0` success, `1` nothing to do (such as `tt pause` with no timer) or another error, `2` usage error or no TTY, `130` cancelled with Ctrl+C or Esc.

---

## Use a scratch data folder

`tt` saves real data. To experiment without mixing test entries into it, set `TT_DATA_DIR` to a new, empty folder. This affects only the current terminal session.

| Shell | Start using a scratch folder | Go back to your real data |
|---|---|---|
| fish | `set -gx TT_DATA_DIR (mktemp -d)` | `set -e TT_DATA_DIR` |
| bash | `export TT_DATA_DIR=$(mktemp -d)` | `unset TT_DATA_DIR` |
| PowerShell | `$env:TT_DATA_DIR = "$env:TEMP\tt-test-$(Get-Random)"` | `Remove-Item Env:TT_DATA_DIR` |

Opening a new terminal also goes back to your real data. To check which folder is in use, look at the `data file` row in `tt doctor`.

---

## 0. Build and copy

On the Linux machine:

```sh
bun install
bun run test                      # unit + end-to-end tests (source)
bun run build:all                 # writes dist/tt-<os>-<arch>[.exe]
TT_BIN=./dist/tt-linux-x64 bun test   # same tests against the compiled binary
```

Copy the matching file to each computer and rename it to `tt` (or `tt.exe`):

| Machine | File |
|---|---|
| Linux x64 | `dist/tt-linux-x64` |
| Mac, Apple Silicon (`uname -m` prints `arm64`) | `dist/tt-darwin-arm64` |
| Windows 11 x64 | `dist/tt-windows-x64.exe` |

Or download an executable that CI built (kept for 14 days). Get the run ID from the first command:

```sh
gh run list -R lastnamevega/tinytime --branch main --limit 5
gh run download <run-id> -R lastnamevega/tinytime -n tt-windows-x64   # or tt-linux-x64, tt-darwin-arm64
```

`build:all` also produces `tt-linux-arm64`, `tt-darwin-x64` (Intel Mac), and `tt-windows-arm64.exe`. Those platforms aren't supported and aren't tested.

Each binary is about 90–115 MB because it includes the Bun runtime.

**Optional but recommended:** if Bun is installed on the Mac or the Windows PC, also run `bun install && bun test && bun run build && TT_BIN=./dist/tt bun test` there. (Use `dist\tt.exe` on Windows.) This checks that a native build works too. On Windows the PTY menu tests are skipped automatically, so section 3 has to be done by hand.

## 1. Install

### Linux

```sh
install -m 755 tt ~/.local/bin/tt     # any folder on PATH
tt --version
```

### macOS

```sh
mkdir -p ~/.local/bin && cp tt ~/.local/bin/tt && chmod +x ~/.local/bin/tt
# Make sure ~/.local/bin is on PATH (fish: fish_add_path ~/.local/bin)
codesign --verify --verbose ~/.local/bin/tt   # record the result
tt --version
```

If it doesn't run, try these fixes in order and **record which ones were needed**:

| Symptom | Fix |
|---|---|
| `codesign --verify` reports "not signed" or "invalid signature", or `tt` prints `killed: 9` / `zsh: killed` | `codesign --force --sign - ~/.local/bin/tt` (ad-hoc local signature) |
| "cannot be opened because the developer cannot be verified" / "Apple could not verify…" | `xattr -d com.apple.quarantine ~/.local/bin/tt`. This only happens if the file came through a browser, AirDrop, or Messages. Copying with `scp` or a USB drive avoids it. |
| Both | Run both commands, `xattr` first. |

Ad-hoc signing with `codesign --sign -` counts as acceptable local signing for Phase 1.

### Windows 11 (PowerShell)

```powershell
$dir = "$env:LOCALAPPDATA\Programs\tt"
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item .\tt.exe "$dir\tt.exe"
Unblock-File "$dir\tt.exe"     # removes "downloaded from internet" mark, if any
# Add to user PATH (once), then open a NEW terminal:
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","User") + ";$dir", "User")
tt --version
```

Record whether SmartScreen or Defender showed a warning, and how long the **very first** `tt --version` took. Defender scans new executables once, so the first run can be slow; that's acceptable if later runs are fast.

## 2. Smoke test (every OS)

| # | Step | Expected |
|---|---|---|
| S1 | `tt --version` | `tt 0.1.0 (bun 1.4.5, <os>-<arch>)` |
| S2 | `tt --help` | Help text lists start, pause, resume, stop, status, edit, report, prompt, doctor, bench, version, and help, with every accepted form of version and help |
| S3 | `tt doctor` | All rows filled in. **`unicode test` shows ▶ ✔ ✖ ● ○ │ └ — é ü as real symbols, not `?` or boxes.** The `shell` row matches what you're using. `time zone` and `local time` are correct, and the time has AM or PM. |
| S4 | `tt frobnicate`, then print the exit code (see table below) | Error on stderr, exit code `2` |
| S5 | `tt start \| cat` (PowerShell: `tt start \| Out-String`) | Prints "needs an interactive terminal" and exits right away. It doesn't hang. |

How to print the last exit code: fish `echo $status` · bash `echo $?` · PowerShell `$LASTEXITCODE`.

Save the `tt doctor` output from each machine; it documents the environment for the results sheet.

## 3. Menu test (every OS × shell)

Run this matrix. Required cells are marked **R**. The others are useful but not blockers.

| OS | fish | bash | PowerShell 7 (`pwsh`) | Other |
|---|---|---|---|---|
| Linux | **R** | **R** | optional | |
| macOS | **R** | **R** (macOS's built-in bash is 3.2; that's fine) | optional | zsh (default shell), optional. Until a Mac is available, CI covers most of M1–M6 (see "Status"). |
| Windows 11 | — | Git Bash, optional, see note | **R** in Windows Terminal | Windows PowerShell 5.1 **R**; old console host (conhost) optional |

Also note the terminal app you used (GNOME Terminal, iTerm2, Terminal.app, Windows Terminal…).

For each required cell, switch to a new [scratch data folder](#use-a-scratch-data-folder), then run these cases in order:

| # | Steps | Expected |
|---|---|---|
| M1 | `tt start` → Enter on the empty name | The message "Name can't be empty" appears and the prompt stays open. |
| M2 | Continue M1: type `Écrire tests`, then Backspace twice and retype `ts`. Press Enter. Type the project `Website` and press Enter. | Accented characters display and delete correctly. Ends with `▶ Écrire tests · Website · 0:00`. Exit code `0`. |
| M3 | `tt start` (the name prompt opens directly, since the only task is running). Type `Planning` → Enter → **↓** to "New project…" → Enter → type `Admin` → Enter | "Website" is preselected in the project list. Ends with `Paused: Écrire tests …` and `▶ Planning · Admin · 0:00`. |
| M4 | `tt pause`, then `tt start` → **↓** → Enter | The highlight moves with the arrow. "Écrire tests" is selected and starts right away as a new task, in "Website". |
| M5 | `tt start` → **Ctrl+C** at the first menu. Repeat at the "Task name" text box and at the project list. | Each time prints "Cancelled. Nothing was changed." Exit code `130`. `tt status` shows the same task as before. |
| M6 | `tt start` → **Esc** at the first menu | Same as M5. |
| M7 | After M4 and M5: type `echo hi` and press Enter | The cursor is visible. Typing echoes normally. The new prompt starts on its own line, with no leftover menu lines or colour bleed. |
| M8 | `tt start`, then resize the window while the menu is open, then finish with Enter | The menu redraws reasonably (minor glitches are OK) and still works. |
| M9 | Shrink the window to ~40 columns and run `tt pause`, then `tt resume` → Enter | Long names wrap or are cut off, and it still works. |

**Note on Git Bash (mintty):** native Windows programs often can't detect mintty as a terminal. If `tt` says "needs an interactive terminal" there, that's expected. Try `winpty tt`, or use Windows Terminal with the Git Bash profile. Record the result; it's not a blocker.

## 4. Startup speed (every OS)

### 4a. Built-in benchmark

```sh
tt bench 50
```

Run it 3 times and record the last result (the first warms caches).

| Result | Verdict |
|---|---|
| median ≤ 50 ms and p95 ≤ 100 ms | **Pass** |
| median 50–100 ms | Borderline; decide with the "feel" test in 4c |
| median > 100 ms | **Fail**: investigate (see 4d) before continuing |

Expected: about 10 ms on Linux (measured: 9.2 ms median, 12.6 ms p95). Measured on Windows 11 in PowerShell 5.1: 12–13 ms for both median and p95. Probably similar on macOS.

### 4b. Cross-check with an external timer

`tt bench` measures from inside Bun. Confirm with the shell (20 runs; divide the total by 20):

```fish
# fish
time for i in (seq 20); tt prompt >/dev/null; end
```
```bash
# bash
time (for i in $(seq 20); do tt prompt >/dev/null; done)
```
```powershell
# PowerShell
(Measure-Command { 1..20 | ForEach-Object { tt prompt | Out-Null } }).TotalMilliseconds / 20
```

The per-run number should be close to the `tt bench` median. PowerShell adds some overhead of its own.

### 4c. Feel test: put it in the prompt

Add `tt prompt` to the prompt **for this session only**. Then hold Enter for a few seconds, and run `cd` a few times.

```fish
# fish
function fish_right_prompt; tt prompt; end
```
```bash
# bash
PS1='$(tt prompt) \w \$ '
```
```powershell
# PowerShell (5.1 and 7)
function prompt { "$(tt prompt) PS $($executionContext.SessionState.Path.CurrentLocation)> " }
```

| # | Check | Expected |
|---|---|---|
| P1 | Hold Enter | Prompts appear as fast as without `tt`. There's no visible stutter. |
| P2 | Look at the ▶ glyph | It shows as ▶. **On PowerShell, especially 5.1, it may appear as `â–¶`.** (It displayed correctly in PowerShell 5.1 on the test Windows 11 machine.) If so, run `[Console]::OutputEncoding = [Text.Encoding]::UTF8` and check again. Record whether that fixed it; Phase 6 will put it in the profile setup. |
| P3 | Glyph and text in fish/bash | Correct, and the cursor sits in the right column. If it's off, that's a prompt-width issue to handle in Phase 6, not a blocker. |

### 4d. If startup is slow

- Run the test again after a few minutes: the first run of a new `.exe` on Windows is slowed by Defender's scan.
- Windows: try adding the install folder to Defender's exclusions, just as a diagnosis, and compare. If exclusions are the only fix, record that.
- Compare with an empty program: `bun build --compile` a file that contains only `console.log("x")`, then time it the same way. If that's also slow, the Bun runtime itself is the problem, not TinyTime, and it's a real argument for Go.

## 5. Results sheet

Copy this into a note or an issue and fill it in.

```
Commit / build date:
Bun version:

                       Linux         macOS          Windows 11
                                     (CI until a Mac is available)
Arch / OS version
Terminal app(s)
S1–S5 smoke            ☐             ☐              ☐
Install fixes needed   n/a           codesign? xattr?   Unblock? SmartScreen?
First-run time                                       (Defender)
M1–M9 fish             ☐             ☐              —
M1–M9 bash             ☐             ☐              Git Bash (opt) ☐
M1–M9 PowerShell 7     (opt) ☐       (opt) ☐        ☐
M1–M9 PowerShell 5.1   —             —              ☐
bench median / p95
External timer / run
P1 feel test           ☐             ☐              ☐
P2 glyph encoding      ☐             ☐              ☐  fix needed? ☐
Notes:
```

## 6. Phase 3: track a real day

This is the last "Done when" item for Phase 3. Use your real data folder, not a scratch one, and keep Toggl running alongside, to compare the reports afterwards (section 8). Mistakes can be fixed with `tt edit` (section 7).

Over a full workday, do each of these at least once:

| # | Step | Expected |
|---|---|---|
| D1 | `tt start` with a new task | The timer starts |
| D2 | `tt start` with a recent task while another is running | The running task is paused and the new one starts |
| D3 | `tt pause`, then `tt resume` later | The same task continues, and the break isn't counted |
| D4 | `tt resume` with several paused tasks | A list appears, most recent first |
| D5 | `tt stop` with a timer running | The task is marked done |
| D6 | `tt stop` with no timer running and at least one paused task | It offers the paused tasks, and the chosen one is marked done without adding time |
| D7 | `tt status` a few times during the day | The task and its total time match Toggl |

Note anything wrong, confusing, or slow, including wording and extra keypresses.

## 7. Phase 4: fix mistakes

This checks the Phase 4 "Done when" item: any mistake can be fixed without opening the data files. Use a [scratch data folder](#use-a-scratch-data-folder) to try each case first, then fix real mistakes as they happen during the day trial in section 6.

| # | Steps | Expected |
|---|---|---|
| E1 | `tt edit`, type part of a project name | The list narrows to matching tasks, most recent first |
| E2 | Rename a task, then "Save changes" | `Saved.` and the new name. `tt start` shows the new name in the recent list. |
| E3 | Change a task's project to another or a new one | Its current project is preselected in the list |
| E4 | Forgot to stop: `tt stop`, then `tt edit` → Change times → the last session → Change end, and type the real end with AM or PM, such as `2:30 PM` | The prefilled time and the session list use AM/PM, and the total drops by the right amount |
| E5 | Change an end to a minute before the start | "A session can't end before it starts" appears and the box stays open |
| E6 | Forgot to start: Change times → Add a session… with a start and end earlier today | The session is added and counted |
| E7 | Add a session that overlaps one of the same task | "It overlaps another session of this task" |
| E8 | Add a session that overlaps a different task | It saves, with a note naming the other task |
| E9 | On a running task: Change times → the running session → Set an end time | The timer stops. `tt status` shows nothing running and the task paused. |
| E10 | Mark a done task as in progress, then a paused one as done | Each status changes; `tt resume` offers the first one |
| E11 | Delete this task… → Yes | `Deleted:` and the name. It's gone from `tt start`, `tt resume`, and `tt edit`. |
| E12 | Make a few changes, then press Esc | "Cancelled. Nothing was changed." and the task is as before |

## 8. Phase 5: reports

The calculations are covered by unit tests. This checks the form, which has no automated test on Windows, and the totals against real data. Reports never change any data, so use your real data folder.

| # | Steps | Expected |
|---|---|---|
| R1 | `tt report` → Enter → Enter → Enter | Both dates are prefilled with today, and "No" is preselected for combining tasks. The report shows today's tasks branching off their projects, each on its own line. A running task says `(running)`. |
| R2 | `tt report`, clear the start date → Enter → Enter → Enter | "first entry" shows in the empty box. The report starts on the day of your first entry. |
| R3 | `tt report`, type `monday` as the start date → Enter | A message asks for YYYY-MM-DD and the box stays open |
| R4 | `tt report`, type an end date before the start date → Enter | A message says the start date is after the end date |
| R5 | `tt report --from` with the first day of the day trial | The totals per task and per project match Toggl |
| R6 | `tt report --to` with today's date, piped to a file | The file has the same report, with accented names intact |
| R7 | With two tasks of the same name and project today: `tt report`, then again with "Yes" for combining | First they have a line each, with the time they started. Then they share one line that says `(2 tasks)`. The totals are the same. |

## Go/no-go

Linux and Windows have passed hands-on testing, and all three platforms pass in CI, including macOS. **Decision: continue with Bun.**

**Continue with Bun (Phase 3 onwards)** if:
- All required smoke and menu cells pass. Cosmetic glitches during resize are OK. On macOS, that means the CI checks, until a Mac is available.
- macOS works without signing or with ad-hoc `codesign --sign -`.
- The median startup is ≤ 50 ms everywhere, or ≤ 100 ms on Windows with no noticeable delay in the feel test.
- Any PowerShell glyph problem is fixed by setting `OutputEncoding`, or by using an ASCII fallback.

**Switch to Go** if any of these holds:
- Menus are unusable in a required shell: keys don't register, the terminal is left broken after exit, or Ctrl+C hangs.
- macOS won't run the binary even after ad-hoc signing.
- Prompt redraws have a noticeable delay on any OS, and 4d doesn't fix it.
