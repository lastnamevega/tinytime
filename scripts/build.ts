// Builds standalone `tt` executables with `bun build --compile`.
//
//   bun scripts/build.ts          build for this machine  -> dist/tt[.exe]
//   bun scripts/build.ts --all        cross-compile every target -> dist/tt-<target>[.exe]
//   bun scripts/build.ts --supported  cross-compile only the supported targets (used by CI)
//
// Cross-compiling downloads the matching Bun runtime the first time per target.

import { $ } from "bun";
import { mkdirSync } from "node:fs";

const TARGETS = [
  "bun-linux-x64",
  "bun-linux-arm64",
  "bun-darwin-arm64",
  "bun-darwin-x64",
  "bun-windows-x64",
  "bun-windows-arm64",
] as const;

/** The platforms PLAN.md supports. --all also builds the others, which are untested. */
const SUPPORTED: readonly string[] = [
  "bun-linux-x64",
  "bun-darwin-arm64",
  "bun-windows-x64",
];

// A CLI runs in arbitrary working directories: never pick up a stray .env,
// bunfig.toml, tsconfig.json or package.json from wherever it is invoked.
const COMMON = [
  "--compile",
  "--minify",
  "--bytecode",
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
  "--no-compile-autoload-tsconfig",
  "--no-compile-autoload-package-json",
];

mkdirSync("dist", { recursive: true });

const supportedOnly = process.argv.includes("--supported");
const all = supportedOnly || process.argv.includes("--all");
const builds = all
  ? TARGETS.filter((t) => !supportedOnly || SUPPORTED.includes(t)).map((t) => ({
      target: t as string | undefined,
      out: `dist/tt-${t.replace(/^bun-/, "")}${t.includes("windows") ? ".exe" : ""}`,
    }))
  : [
      {
        target: undefined,
        out: `dist/tt${process.platform === "win32" ? ".exe" : ""}`,
      },
    ];

let failed = 0;
for (const { target, out } of builds) {
  const targetFlag = target ? [`--target=${target}`] : [];
  // Bun only allows the Windows metadata flags when the build host is Windows.
  const windowsFlags =
    process.platform === "win32" &&
    (target === undefined || target.includes("windows"))
      ? [
          "--windows-title=TinyTime",
          "--windows-description=TinyTime time tracker",
        ]
      : [];
  const r =
    await $`bun build ./src/index.ts ${COMMON} ${targetFlag} ${windowsFlags} --outfile ${out}`
      .nothrow()
      .quiet();
  if (r.exitCode === 0) {
    console.log(`ok    ${out}`);
  } else {
    failed++;
    console.error(`FAIL  ${out}\n${r.stderr.toString()}${r.stdout.toString()}`);
  }
}

if (builds.some((b) => b.out.includes("darwin"))) {
  console.log(
    "\nmacOS binaries built on another OS may need signing on the Mac: see TESTING.md, section 1 (Install, macOS).",
  );
}
process.exit(failed ? 1 : 0);
