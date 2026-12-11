#!/usr/bin/env bash
# Smoke checks S1-S5 from TESTING.md, run against a `tt` executable.
#
#   scripts/ci/smoke.sh <path-to-tt> <expected platform-arch, e.g. darwin-arm64>
#
# Works in bash 3.2 (macOS) and Git Bash (Windows).
set -euo pipefail

tt=$1
platform=$2
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export TT_DATA_DIR="$tmp/data" TT_CONFIG_DIR="$tmp/config" # never touch real data or settings when run locally

fail() {
  echo "FAIL: $*" >&2
  echo "- :x: smoke: $*" >>"$summary"
  exit 1
}
pass() { echo "ok    $*"; }

# S1: version, and that it is the build for this platform.
version=$("$tt" --version) || fail "--version exited $?"
case "$version" in
  "tt "*"(bun "*", $platform)") pass "S1 $version" ;;
  *) fail "S1 --version printed '$version', expected a $platform build" ;;
esac

# S2: help lists the commands.
help=$("$tt" --help) || fail "S2 --help exited $?"
for word in start pause resume stop status edit report prompt doctor bench version help --version -v --help -h; do
  case "$help" in *"$word"*) ;; *) fail "S2 --help doesn't mention '$word'" ;; esac
done
pass "S2 --help"

# S3: doctor fills in every row and prints the Unicode test line intact.
doctor=$("$tt" doctor) || fail "S3 doctor exited $?"
for key in "bun" "os" "shell" "config file" "time zone" "local time"; do
  case "$doctor" in *"$key"*) ;; *) fail "S3 doctor has no '$key' row" ;; esac
done
case "$doctor" in
  *"▶ ✔ ✖ ● ○ │ └ — é ü"*) pass "S3 doctor (Unicode line intact)" ;;
  *) fail "S3 doctor's Unicode test line is wrong" ;;
esac

# S4: unknown command -> exit 2, message on stderr, nothing on stdout.
set +e
"$tt" frobnicate >"$tmp/out" 2>"$tmp/err"
code=$?
set -e
[ "$code" -eq 2 ] || fail "S4 unknown command exited $code, expected 2"
[ ! -s "$tmp/out" ] || fail "S4 unknown command wrote to stdout"
grep -q 'unknown command "frobnicate"' "$tmp/err" || fail "S4 stderr: $(cat "$tmp/err")"
pass "S4 unknown command"

# S5: a menu (`tt start`) without a TTY exits right away instead of hanging.
# (The job's timeout catches a hang.)
set +e
"$tt" start <"$tmp/out" >"$tmp/out2" 2>"$tmp/err"
code=$?
set -e
[ "$code" -eq 2 ] || fail "S5 menu without a TTY exited $code, expected 2"
grep -q "interactive terminal" "$tmp/err" || fail "S5 stderr: $(cat "$tmp/err")"
pass "S5 menu without a TTY"

echo "- :white_check_mark: smoke S1-S5 passed (\`$version\`)" >>"$summary"
