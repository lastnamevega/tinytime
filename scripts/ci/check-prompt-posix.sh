#!/usr/bin/env bash
# Runs `tt prompt` from bash and fish, the way a prompt function would
# (command substitution with `tt` found on PATH), and checks the output
# byte for byte, including the ▶ glyph.
#
#   scripts/ci/check-prompt-posix.sh
#
# On macOS it also uses /bin/bash, the system bash 3.2. fish is required
# except on Windows, where PLAN.md doesn't support it.
set -euo pipefail

summary=${GITHUB_STEP_SUMMARY:-/dev/null}
# Written with octal escapes so this file's own encoding can't matter.
expected=$(printf '\342\226\266 ABC-123 Fix login redirect 1:23')
failed=0

check() {
  local label=$1 got=$2
  if [ "$got" = "$expected" ]; then
    echo "ok    $label: $got"
    echo "- :white_check_mark: \`tt prompt\` from $label: output and glyph correct" >>"$summary"
  else
    echo "FAIL  $label: got '$got'" >&2
    printf '%s' "$got" | od -c | head -5 >&2
    echo "- :x: \`tt prompt\` from $label: unexpected output" >>"$summary"
    failed=1
  fi
}

shells="bash"
[ "$(uname -s)" = Darwin ] && shells="$shells /bin/bash"
for sh in $shells; do
  label="$sh $("$sh" -c 'echo "$BASH_VERSION"')"
  check "$label" "$("$sh" -c 'printf "%s" "$(tt prompt)"')"
done

if command -v fish >/dev/null; then
  check "$(fish --version)" "$(fish -c 'printf "%s" (tt prompt)')"
else
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) echo "skip  fish: not used on Windows" ;;
    *) echo "FAIL  fish is not installed" >&2; failed=1 ;;
  esac
fi

exit "$failed"
