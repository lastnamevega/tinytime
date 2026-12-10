#!/usr/bin/env bash
# Answers PLAN.md Phase 2's macOS signing question for the executable that
# was cross-compiled on Linux: does it run as is, or does it need an ad-hoc
# signature (`codesign --sign -`)? If it needs one, it signs the file so the
# later steps can test it, and says so in the job summary.
#
#   scripts/ci/macos-signing.sh <path-to-tt>
set -uo pipefail

tt=$1
summary=${GITHUB_STEP_SUMMARY:-/dev/null}

verify=$(codesign --verify --verbose=2 "$tt" 2>&1)
verify_code=$?
details=$(codesign --display --verbose=2 "$tt" 2>&1)

"$tt" --version
run_code=$?

if [ "$run_code" -eq 0 ]; then
  result="Runs as built on Linux. No signing needed (codesign --verify exit $verify_code)."
else
  echo "tt exited $run_code before signing (137 means macOS killed it). Signing ad hoc..."
  codesign --force --sign - "$tt" || exit 1
  if "$tt" --version; then
    result="Needs ad-hoc signing: exited $run_code as built, runs after codesign --sign -."
  else
    result="Fails even after ad-hoc signing (exit $?). This is a Go-switch criterion."
    echo "::error title=macOS signing::$result"
    run_code=-1
  fi
fi

echo "::notice title=macOS signing::$result"
{
  echo "### macOS signing"
  echo
  echo "**$result**"
  echo
  echo '<details><summary>codesign output</summary>'
  echo
  echo '```'
  echo "\$ codesign --verify --verbose=2 tt   (exit $verify_code)"
  echo "$verify"
  echo
  echo "\$ codesign --display --verbose=2 tt"
  echo "$details"
  echo '```'
  echo
  echo '</details>'
  echo
} >>"$summary"

[ "$run_code" -ne -1 ]
