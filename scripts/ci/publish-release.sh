#!/usr/bin/env bash
# Publishes the executables that CI built as a GitHub release of HEAD. CI has
# tested the Linux and Windows ones. macOS is tested only by hand (macos.yml).
#
#   scripts/ci/publish-release.sh <version> <folder with the executables>
#
# Needs gh (with GH_TOKEN and GH_REPO), bun, and the full history and all tags.
set -euo pipefail

version=$1
dir=$2
tag="v$version"

# "Re-run failed jobs" reuses the version from the first attempt, and other
# commits may have been released since then.
expected=$(bun scripts/ci/release-version.ts)
[ -n "$expected" ] || exit 0
if [ "$expected" != "$version" ]; then
  echo "::error::Built as $version, but the next version is now $expected. Use \"Re-run all jobs\"."
  exit 1
fi

chmod +x "$dir/tt-linux-x64"
actual=$("$dir/tt-linux-x64" --version)
case "$actual" in
  "tt $version "*) ;;
  *) echo "::error::The executable says '$actual', expected $version."; exit 1 ;;
esac

sha=$(git rev-parse HEAD)
previous=$(git -c versionsort.suffix=- tag --list --merged HEAD --sort=-v:refname |
  awk '/^v[0-9]+\.[0-9]+\.[0-9]+$/ && !found { print; found = 1 }')
notes=$(mktemp)
trap 'rm -f "$notes"' EXIT

# Subjects go in code spans, so that an @name in one doesn't notify anybody.
if [ -n "$previous" ]; then
  echo "Changes since $previous:"
  echo
  # shellcheck disable=SC2016 # the backticks are literal
  git log -n 200 --format='%H %s' "$previous..HEAD" | tr '`' "'" | sed -E 's/^([^ ]+) (.*)$/- \1 `\2`/'
else
  echo "First release, built from $sha."
fi >"$notes"

# Given files, gh uploads to a draft and publishes last, so the tag only
# appears once the release is complete.
gh release create "$tag" \
  "$dir/tt-linux-x64" "$dir/tt-darwin-arm64" "$dir/tt-windows-x64.exe" \
  --target "$sha" --title "$tag" --notes-file "$notes" --latest

echo "### Released $tag" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
