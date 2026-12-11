#!/usr/bin/env bash
# Runs `tt prompt` from bash and fish, the way a prompt does (command
# substitution with `tt` found on PATH), and checks the output byte for byte,
# including the ▶ glyph. Then checks the `tt init` setup for each shell: it
# adds the task to the prompt, keeps the prompt that was there, leaves the
# last exit status alone, and does nothing more if it's loaded twice.
#
#   scripts/ci/check-prompt-posix.sh
#
# Needs bun, to write the test data. Uses temporary data and config folders.
# On macOS it also uses /bin/bash, the system bash 3.2. fish is required
# except on Windows, where PLAN.md doesn't support it.
set -euo pipefail

summary=${GITHUB_STEP_SUMMARY:-/dev/null}
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export TT_DATA_DIR="$tmp/data" TT_CONFIG_DIR="$tmp/config"
bun "$here/seed-prompt.ts" "$TT_DATA_DIR"

# Written with octal escapes so this file's own encoding can't matter.
expected=$(printf '\342\226\266 ABC-123 Fix login redirect 1:23')
failed=0

check() {
  local label=$1 got=$2 want=$3
  if [ "$got" = "$want" ]; then
    echo "ok    $label: $got"
    echo "- :white_check_mark: $label: output and glyph correct" >>"$summary"
  else
    echo "FAIL  $label: got '$got', expected '$want'" >&2
    printf '%s' "$got" | od -c | head -5 >&2
    echo "- :x: $label: unexpected output" >>"$summary"
    failed=1
  fi
}

shells="bash"
[ "$(uname -s)" = Darwin ] && shells="$shells /bin/bash"
for sh in $shells; do
  label="$sh $("$sh" -c 'echo "$BASH_VERSION"')"
  check "\`tt prompt\` from $label" "$("$sh" -c 'printf "%s" "$(tt prompt)"')" "$expected"
  # PS1 must become '$(__tt_prompt)' plus the old PS1, once. __tt_prompt
  # prints the segment and a space, and returns the previous exit status.
  got=$("$sh" -c '
    PS1="old\$ "
    eval "$(tt init bash)"
    eval "$(tt init bash)"
    [ "$PS1" = "\$(__tt_prompt)old\$ " ] || { echo "PS1 is: $PS1"; exit 0; }
    false
    __tt_prompt
    echo "status $?"')
  check "\`tt init bash\` in $label" "$got" "$expected status 1"
done

if command -v fish >/dev/null; then
  label=$(fish --version)
  check "\`tt prompt\` from $label" "$(fish -c 'printf "%s" (tt prompt)')" "$expected"
  check "\`tt init fish\` in $label (no right prompt before)" "$(fish -c 'tt init fish | source; fish_right_prompt')" "$expected"
  got=$(fish -c '
    function fish_right_prompt; echo -n "(status $status)"; end
    tt init fish | source
    tt init fish | source
    false
    fish_right_prompt')
  check "\`tt init fish\` in $label (keeps the right prompt)" "$got" "$expected (status 1)"
else
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) echo "skip  fish: not used on Windows" ;;
    *) echo "FAIL  fish is not installed" >&2; failed=1 ;;
  esac
fi

exit "$failed"
