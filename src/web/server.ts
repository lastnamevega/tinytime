#!/usr/bin/env bun
// TinyTime in the browser: `bun run web`, then open the address it prints.
// It uses the same settings and data as `tt` (and honors TT_CONFIG_DIR and
// TT_DATA_DIR), and only listens on this computer.
//
//   bun src/web/server.ts [--port N]     (default 4321, or $PORT)

import index from "./index.html";
import { guardedRoutes } from "./routes";

const portArg = process.argv.indexOf("--port");
const port = Number(portArg >= 0 ? process.argv[portArg + 1] : (process.env.PORT ?? 4321));
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  process.stderr.write("tt web: --port must be a number from 0 to 65535\n");
  process.exit(2);
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  routes: {
    "/": index,
    ...guardedRoutes(),
    "/api/*": () => Response.json({ error: "not found" }, { status: 404 }),
  },
  development: process.env.NODE_ENV !== "production" && { hmr: true, console: true },
});

process.stdout.write(`TinyTime web: ${server.url}\n`);
