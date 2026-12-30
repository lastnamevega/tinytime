// TinyTime in the browser: `tt web`, then open the address it prints. It runs
// inside the `tt` process, so stopping `tt web` (Ctrl+C, or killing it) stops
// the web app too. It uses the same settings and data as the rest of `tt`
// (and honors TT_CONFIG_DIR and TT_DATA_DIR), and only listens on this computer.

import { DEFAULT_WEB_PORT, parsePort } from "../cli";
import { isCompiled } from "../diagnostics";
import index from "./index.html";
import { guardedRoutes } from "./routes";

/** Serves the web app until the process is stopped. `port` defaults to $PORT, then DEFAULT_WEB_PORT. */
export function serveWeb(port?: number) {
  if (port === undefined) {
    const fromEnv = process.env.PORT?.trim();
    port = fromEnv ? parsePort(fromEnv) : DEFAULT_WEB_PORT;
    if (port === undefined)
      return fail(`PORT must be a number from 0 to 65535, got "${fromEnv}"`, 2);
  }

  let server: Bun.Server<undefined>;
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      // Otherwise a second `tt web` could share the port and get half the requests.
      reusePort: false,
      routes: {
        "/": index,
        ...guardedRoutes(),
        "/api/*": () => Response.json({ error: "not found" }, { status: 404 }),
      },
      // Reload the page on changes when running from source; the compiled `tt`
      // serves the page as bundled at build time.
      development: !isCompiled() &&
        process.env.NODE_ENV !== "production" && { hmr: true, console: true },
    });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "EADDRINUSE")
      return fail(
        `port ${port} is in use. Try another: tt web --port N (0 picks a free one)`,
        1,
      );
    throw err;
  }

  // Without this, Ctrl+C would still end the process, and the server with
  // it; this lets open requests finish and says so.
  const shutdown = () => {
    process.stdout.write("\nTinyTime web: stopped\n");
    void server.stop().finally(() => process.exit(0));
    // A second Ctrl+C, or a request that never finishes, doesn't wait.
    setTimeout(() => process.exit(0), 2000).unref();
    for (const signal of SIGNALS) process.on(signal, () => process.exit(0));
  };
  for (const signal of SIGNALS) process.once(signal, shutdown);

  process.stdout.write(`TinyTime web: ${server.url}\nPress Ctrl+C to stop.\n`);
}

function fail(message: string, code: number) {
  process.stderr.write(`tt: web: ${message}\n`);
  process.exitCode = code;
}

const SIGNALS =
  process.platform === "win32"
    ? (["SIGINT"] as const)
    : (["SIGINT", "SIGTERM", "SIGHUP"] as const);
