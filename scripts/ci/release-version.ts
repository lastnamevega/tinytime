// Prints the version to release HEAD as, or nothing if it shouldn't be released.
//
//   bun scripts/ci/release-version.ts
//
// The version is package.json's if that is above the newest vX.Y.Z tag, and
// otherwise that tag's with the patch number raised by one. So patches are
// automatic, and a minor or major release is an edit to package.json.
//
// Needs the full history and all tags (checkout with fetch-depth: 0).

import { $, semver } from "bun";
import pkg from "../../package.json" with { type: "json" };

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

if (!VERSION.test(pkg.version)) {
  console.error(
    `::error::package.json's version must be X.Y.Z, not "${pkg.version}"`,
  );
  process.exit(1);
}

const latest = (await $`git tag --list ${"v*"}`.text())
  .split("\n")
  .map((tag) => tag.slice(1))
  .filter((version) => VERSION.test(version))
  .sort(semver.order)
  .at(-1);

if (latest) {
  // HEAD is already in the newest release: this is a re-run of that commit or
  // of an older one, and a higher number on it would be a downgrade.
  const { exitCode, stderr } =
    await $`git merge-base --is-ancestor HEAD ${`v${latest}^{commit}`}`
      .nothrow()
      .quiet();
  if (exitCode === 0) {
    console.error(
      `::notice::Not releasing: this commit is already included in v${latest}.`,
    );
    process.exit(0);
  }
  if (exitCode !== 1)
    throw new Error(`git merge-base failed: ${stderr.toString()}`);
}

console.log(
  !latest || semver.order(pkg.version, latest) > 0
    ? pkg.version
    : nextPatch(latest),
);

function nextPatch(version: string): string {
  const [major, minor, patch] = version.split(".");
  return `${major}.${minor}.${Number(patch) + 1}`;
}
