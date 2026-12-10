# TinyTime (`tt`)

A personal time-tracking CLI. Design and build order: [PLAN.md](PLAN.md).

**Status:** Phases 1 and 2 are done. `tt` is still a trivial executable with one menu. It runs on Linux, macOS, and Windows, and CI checks all three on every push. See [TESTING.md](TESTING.md) for the cross-OS test plan.

## Develop

```sh
bun install
bun run dev            # run from source (same as: bun src/index.ts)
bun run test           # unit + end-to-end tests
bun run typecheck
```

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
| `src/index.ts` | Entry point and commands (`menu`, `prompt`, `doctor`, `bench`) |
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
