// The API routes, kept apart from the page so the tests can call them
// directly. See src/web/api.ts for what each one does.

import * as api from "./api";
import { Exit } from "../ui";

type Handler = (req: Request) => Promise<Response>;

/**
 * Turns an action into a JSON handler. An Exit is a refused request, with its
 * message, as the CLI would print it. Any other error is a rule broken
 * meanwhile (such as a task changed on another computer).
 */
function action<T>(run: (body: any, req: Request) => T | Promise<T>): Handler {
  return async (req) => {
    let body: any = {};
    if (req.method === "POST") {
      try {
        body = await req.json();
      } catch {
        return Response.json(
          { error: "the request isn't valid JSON" },
          { status: 400 },
        );
      }
      if (typeof body !== "object" || body === null) body = {};
    }
    try {
      const result = await run(body, req);
      return Response.json(
        Array.isArray(result)
          ? { lines: result }
          : typeof result === "string"
            ? { text: result }
            : result,
      );
    } catch (err) {
      if (err instanceof Exit)
        return Response.json(
          { error: err.message, code: err.code },
          { status: err.code === 2 ? 400 : 409 },
        );
      return Response.json(
        { error: err instanceof Error ? err.message : String(err), code: 1 },
        { status: 409 },
      );
    }
  };
}

export const API_ROUTES: Record<
  string,
  Partial<Record<"GET" | "POST", Handler>>
> = {
  "/api/state": { GET: action(() => api.getState()) },
  "/api/start": { POST: action(api.start) },
  "/api/pause": { POST: action(api.pause) },
  "/api/resume": { POST: action(api.resume) },
  "/api/stop": { POST: action(api.stop) },
  "/api/edit": { POST: action(api.saveEdit) },
  "/api/edit/bulk": { POST: action(api.saveBulkEdit) },
  "/api/delete": { POST: action(api.deleteEdit) },
  "/api/delete/bulk": { POST: action(api.deleteBulkEdit) },
  "/api/report": { POST: action(api.report) },
  "/api/setup": { GET: action(() => api.setupInfo()), POST: action(api.setup) },
  "/api/setup/folder": {
    POST: action((body) => api.setupFolder(String(body.folder ?? ""))),
  },
  "/api/doctor": { GET: action(() => api.doctor()) },
  "/api/bench": { POST: action(api.runBench) },
};

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The server only listens on this computer, but a web page open in the same
 * browser could still send it requests. Only this app's own page may: the
 * Host must be local (against DNS rebinding), and a POST must come from the
 * same origin, as JSON (which other sites can't send without asking first).
 */
export function allowed(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  if (!LOCAL_HOSTS.has(host.replace(/:\d+$/, ""))) return false;
  if (req.method === "GET") return true;
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== `http://${host}`) return false;
  return (req.headers.get("content-type") ?? "").startsWith("application/json");
}

/** The routes as Bun.serve takes them, each behind `allowed`. */
export function guardedRoutes() {
  const forbidden = () =>
    Response.json({ error: "forbidden" }, { status: 403 });
  return Object.fromEntries(
    Object.entries(API_ROUTES).map(([route, methods]) => [
      route,
      Object.fromEntries(
        Object.entries(methods).map(([method, handler]) => [
          method,
          (req: Request) => (allowed(req) ? handler(req) : forbidden()),
        ]),
      ),
    ]),
  );
}
