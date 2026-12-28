// Import this first in any test file that reaches the settings, the home
// folder or a child process. It cuts the test process off from the real ones
// before anything saves the environment, so "restoring" it after a test,
// or a timed-out test that's still running, can't reach them either.

import { spyOn } from "bun:test";
import os from "node:os";
import path from "node:path";

// Inside a file, so that nothing can be created there.
const nowhere = path.join(import.meta.path, "no-home");
Object.assign(process.env, {
  HOME: nowhere,
  USERPROFILE: nowhere,
  APPDATA: nowhere,
  LOCALAPPDATA: nowhere,
  XDG_CONFIG_HOME: nowhere,
  XDG_DATA_HOME: nowhere,
  TT_CONFIG_DIR: nowhere,
  // bun test's default, unless TZ is set. Expected dates depend on it.
  TZ: "UTC",
  // fetch would send even requests to 127.0.0.1 through a proxy.
  NO_PROXY: "127.0.0.1,localhost",
  no_proxy: "127.0.0.1,localhost",
});
delete process.env.TT_DATA_DIR;

// Bun's os.homedir() ignores changes to HOME made while running. Follow them.
spyOn(os, "homedir").mockImplementation(() => process.env.HOME ?? nowhere);
