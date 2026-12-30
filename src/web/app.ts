/// <reference lib="dom" />
// TinyTime in the browser. Each tab is one or more `tt` commands. The server
// (src/web/api.ts) reads and writes the data with the CLI's own code; this page
// asks what the CLI's menus ask, with the same checks and messages.
//
// Drafts in "Edit" are checked here with the CLI's pure rules (src/editing.ts,
// src/tasks.ts), in the browser's time zone. The server listens only on this
// computer, so that's the same zone, and a banner says so if it isn't.

import { formatRate, parseRate, RATE_HINT, type Rate } from "../billing";
import { formatElapsed } from "../cli";
import {
  bulkSummary,
  changesAny,
  inCommon,
  pickOptions,
  plural,
  ratesText,
  resolveTime,
  statusText,
  taskOption,
  timeProblem,
  type Option,
} from "../editing";
import {
  byRecency,
  cloneCandidates,
  editKey,
  elapsedMs,
  isRunning,
  pausedTasks,
  recentProjects,
  runningTasks,
  withChanges,
  withStatus,
  type BulkChanges,
  type Session,
  type Task,
} from "../tasks";
import {
  DATE_FORMAT_HINT,
  formatDateTime,
  formatSession,
  parseLocalDate,
  TIME_FORMAT_HINT,
} from "../time";
import type { SetupInfo, SetupResult, State } from "./api";

// --- Small DOM helpers ---

type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, unknown>;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function")
      el.addEventListener(key.slice(2), value as EventListener);
    else if (key === "class") el.className = String(value);
    else if (
      key === "value" ||
      key === "checked" ||
      key === "disabled" ||
      key === "selected"
    )
      (el as any)[key] = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (Array.isArray(c)) append(el, c);
    else if (c !== null && c !== undefined && c !== false)
      el.appendChild(
        typeof c === "object" ? c : document.createTextNode(String(c)),
      );
  }
}

const $ = (id: string) => document.getElementById(id)!;
const lines = (text: string[]) => h("pre", {}, text.join("\n"));

let nextId = 0;
/** A label for the control that follows it. */
function labelFor<T extends HTMLElement>(
  label: Child,
  control: T,
): [HTMLLabelElement, T] {
  control.id ||= `field-${++nextId}`;
  return [h("label", { for: control.id }, label), control];
}

/** A labelled text box, kept in `store[key]`. */
function textField(
  label: Child,
  store: Record<string, any>,
  key: string,
  opts: Props = {},
  onInput?: () => void,
) {
  return labelFor(
    label,
    h("input", {
      type: "text",
      value: store[key] ?? "",
      oninput: (e: Event) => {
        store[key] = (e.target as HTMLInputElement).value;
        onInput?.();
      },
      ...opts,
    }),
  );
}

/** A list to choose one item from, as the CLI's select menus. */
function choiceList(
  options: Option[],
  selected: string | undefined,
  onPick: (value: string) => void,
  onOpen?: (value: string) => void,
) {
  return h(
    "div",
    { class: "choices", role: "listbox" },
    options.map((o) =>
      h(
        "button",
        {
          type: "button",
          role: "option",
          class: `choice${o.value === selected ? " selected" : ""}`,
          "aria-selected": String(o.value === selected),
          onclick: () => onPick(o.value),
          ondblclick: () => onOpen?.(o.value),
        },
        h("span", {}, o.label),
        o.hint && h("span", { class: "hint" }, o.hint),
      ),
    ),
  );
}

// --- Talking to the server ---

class ApiError extends Error {}

async function call<T = { lines: string[] }>(
  url: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(
    url,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const data = await res
    .json()
    .catch(() => ({ error: `the server answered ${res.status}` }));
  if (!res.ok)
    throw new ApiError(data.error ?? `the server answered ${res.status}`);
  return data as T;
}

/** Shows a command's output, or its error as the CLI prints it. */
function showOutput(text: string[], failed = false) {
  const out = $("output");
  out.replaceChildren(
    h(
      "button",
      {
        class: "close",
        title: "Dismiss",
        onclick: () => out.replaceChildren(),
      },
      "×",
    ),
    lines(failed ? text.map((l) => `tt: ${l}`) : text),
  );
  out.classList.toggle("failed", failed);
}

/** Runs an action. Its output is shown; then the data is reloaded. */
async function run(action: () => Promise<string[]>, after?: () => void) {
  try {
    showOutput(await action());
    after?.();
  } catch (err) {
    showOutput([(err as Error).message], true);
  }
  await refresh();
}

/** A Yes/No question, as the CLI's confirm. */
function ask(message: string, defaultYes = false): Promise<boolean> {
  const dialog = $("confirm") as HTMLDialogElement;
  $("confirm-message").textContent = message;
  dialog.returnValue = "";
  dialog.showModal();
  $(defaultYes ? "confirm-yes" : "confirm-no").focus();
  return new Promise((resolve) =>
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "yes"),
      { once: true },
    ),
  );
}

// --- State and tabs ---

const TABS = {
  track: "Track",
  edit: "Edit",
  report: "Report",
  setup: "Setup",
  prompt: "Prompt",
  doctor: "Doctor",
  help: "Help",
} as const;
type Tab = keyof typeof TABS;
/** These need the data, so before setup they show setup instead, like the CLI's first run. */
const NEEDS_DATA: Tab[] = ["track", "edit", "report"];

let state: State | undefined;
let tab: Tab =
  (location.hash.slice(1) as Tab) in TABS
    ? (location.hash.slice(1) as Tab)
    : "track";

async function refresh(full = true) {
  try {
    state = await call<State>("/api/state");
  } catch (err) {
    $("banners").replaceChildren(
      h(
        "div",
        { class: "banner error" },
        `Can't reach the TinyTime server: ${(err as Error).message}`,
      ),
    );
    return;
  }
  renderChrome();
  if (full) render();
  else $("status-lines")?.replaceChildren(lines(state.status));
}

function renderChrome() {
  if (!state) return;
  const prompt = $("prompt");
  prompt.textContent =
    state.prompt.text || (state.setUp ? "no timer running" : "not set up");
  prompt.classList.toggle(
    "running",
    !!state.prompt.text && state.prompt.text !== "tt?",
  );
  document.title = state.prompt.text
    ? `${state.prompt.text} · TinyTime`
    : "TinyTime";

  $("nav").replaceChildren(
    ...Object.entries(TABS).map(([key, label]) =>
      h(
        "button",
        {
          class: key === tab ? "active" : "",
          onclick: () => switchTab(key as Tab),
        },
        label,
      ),
    ),
  );

  const banners: Child[] = [];
  if (state.configError)
    banners.push(
      h("div", { class: "banner error" }, `tt: ${state.configError}`),
    );
  if (state.unreadable.length)
    banners.push(
      h(
        "div",
        { class: "banner warn" },
        `tt: skipped unreadable data: ${state.unreadable.join(", ")}`,
      ),
    );
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (browserZone !== state.timeZone) {
    banners.push(
      h(
        "div",
        { class: "banner warn" },
        `This browser's time zone (${browserZone}) isn't the server's (${state.timeZone}). Times are read and shown in the server's zone, except while editing sessions.`,
      ),
    );
  }
  $("banners").replaceChildren(...(banners as Node[]));
}

function switchTab(next: Tab) {
  tab = next;
  history.replaceState(null, "", `#${next}`);
  $("output").replaceChildren();
  renderChrome();
  render();
}

function render() {
  if (!state) return;
  const main = $("main");
  if (!state.setUp && NEEDS_DATA.includes(tab)) {
    main.replaceChildren(setupView(true));
    return;
  }
  const views: Record<Tab, () => Node> = {
    track: trackView,
    edit: editView,
    report: reportView,
    setup: () => setupView(false),
    prompt: promptView,
    doctor: doctorView,
    help: helpView,
  };
  main.replaceChildren(views[tab]());
}

// --- Track: status, start, pause, resume, stop ---

const track = {
  at: "",
  ago: "",
  /** A task id to clone, or NEW. */
  choice: undefined as string | undefined,
  name: "",
  /** An index into the projects, or NEW. */
  project: undefined as string | undefined,
  newProject: "",
  rate: "",
  resumeId: undefined as string | undefined,
  stopId: undefined as string | undefined,
  error: "",
};
const NEW = "new";

const timeOptions = () => ({ at: track.at, ago: track.ago });
const clearTime = () => Object.assign(track, { at: "", ago: "" });

function trackView(): Node {
  const tasks = state!.tasks;
  const running = runningTasks(tasks);
  const paused = pausedTasks(tasks);
  const now = new Date();

  const status = h(
    "section",
    { class: "panel" },
    h("h2", {}, "Status"),
    h("div", { id: "status-lines" }, lines(state!.status)),
  );

  const when = h(
    "section",
    { class: "panel" },
    h(
      "h2",
      {},
      "When ",
      h(
        "span",
        { class: "hint" },
        "(optional: for a forgotten timer; leave both empty for now)",
      ),
    ),
    h(
      "div",
      { class: "grid" },
      h(
        "div",
        {},
        textField(
          [
            "At ",
            h(
              "span",
              { class: "hint" },
              "9:15 AM, 2pm, 14:30 or 2026-12-10 4:45 PM",
            ),
          ],
          track,
          "at",
          {
            placeholder: "now",
          },
        ),
      ),
      h(
        "div",
        {},
        textField(
          ["Ago ", h("span", { class: "hint" }, "20m, 1h, 1h30m or 1:30")],
          track,
          "ago",
          { placeholder: "now" },
        ),
      ),
    ),
    h(
      "p",
      { class: "hint" },
      "Applies to Start, Pause, Resume and Stop. Without AM or PM, a time is 24-hour.",
    ),
  );

  // Start
  const recent = cloneCandidates(tasks);
  const choice = recent.length
    ? track.choice &&
      (track.choice === NEW || recent.some((t) => t.id === track.choice))
      ? track.choice
      : recent[0]!.id
    : NEW;
  track.choice = choice;
  const projects = recentProjects(tasks);
  const project = projects.length ? (track.project ?? "0") : NEW;
  const startForm: Child[] = [];
  if (recent.length) {
    startForm.push(
      h("label", {}, "Start which task?"),
      choiceList(
        [
          ...recent.map((t) => ({
            value: t.id,
            label: t.name,
            hint: t.rate ? `${t.project} · ${formatRate(t.rate)}` : t.project,
          })),
          { value: NEW, label: "New task…" },
        ],
        choice,
        (v) => {
          track.choice = v;
          render();
        },
        (v) => {
          track.choice = v;
          void doStart();
        },
      ),
    );
  }
  if (choice === NEW) {
    startForm.push(
      ...textField("Task name", track, "name", { placeholder: "Name" }),
    );
    if (projects.length) {
      startForm.push(
        ...labelFor(
          "Project",
          h(
            "select",
            {
              onchange: (e: Event) => {
                track.project = (e.target as HTMLSelectElement).value;
                render();
              },
            },
            [
              ...projects.map((p, i) => ({ value: String(i), label: p })),
              { value: NEW, label: "New project…" },
            ].map((o) =>
              h(
                "option",
                { value: o.value, selected: o.value === project },
                o.label,
              ),
            ),
          ),
        ),
      );
    }
    if (project === NEW)
      startForm.push(
        ...textField("Project name", track, "newProject", {
          placeholder: "Project",
        }),
      );
    startForm.push(
      ...textField(
        `Billable rate (${RATE_HINT}, or empty for none)`,
        track,
        "rate",
        { placeholder: "none" },
      ),
    );
  }

  async function doStart() {
    track.error = "";
    let body: object;
    if (track.choice !== NEW) body = { cloneId: track.choice };
    else {
      const name = track.name.trim();
      const projectName =
        project === NEW ? track.newProject.trim() : projects[Number(project)];
      const rate = track.rate.trim() ? parseRate(track.rate) : undefined;
      track.error = !name
        ? "Name can't be empty"
        : !projectName
          ? "Project can't be empty"
          : typeof rate === "string"
            ? rate
            : "";
      if (track.error) return render();
      body = { name, project: projectName, rate: track.rate };
    }
    await run(
      () =>
        call("/api/start", { ...body, ...timeOptions() }).then((r) => r.lines),
      () => {
        clearTime();
        Object.assign(track, {
          name: "",
          rate: "",
          newProject: "",
          choice: undefined,
          project: undefined,
        });
      },
    );
  }

  const start = h(
    "section",
    { class: "panel" },
    h(
      "h2",
      {},
      "Start ",
      h("span", { class: "hint" }, "pauses the running task"),
    ),
    startForm,
    track.error && h("div", { class: "field-error" }, track.error),
    h(
      "div",
      { class: "row" },
      h("button", { class: "primary", onclick: doStart }, "Start"),
    ),
  );

  // Pause, resume, stop
  const resumeId =
    paused.length > 1
      ? paused.some((t) => t.id === track.resumeId)
        ? track.resumeId
        : paused[0]!.id
      : paused[0]?.id;
  const stopId =
    !running.length && paused.length
      ? paused.some((t) => t.id === track.stopId)
        ? track.stopId
        : paused[0]!.id
      : undefined;
  const clock = h(
    "section",
    { class: "panel" },
    h("h2", {}, "Pause, resume, stop"),
    h(
      "div",
      { class: "row" },
      h(
        "button",
        {
          onclick: () =>
            run(
              () => call("/api/pause", timeOptions()).then((r) => r.lines),
              clearTime,
            ),
        },
        "Pause",
      ),
      h(
        "span",
        { class: "hint" },
        "Stop the clock; the task stays in progress",
      ),
    ),
    paused.length > 1 && [
      h("label", {}, "Resume which task?"),
      choiceList(
        paused.map((t) => taskOption(t, now)),
        resumeId,
        (v) => {
          track.resumeId = v;
          render();
        },
      ),
    ],
    h(
      "div",
      { class: "row" },
      h(
        "button",
        {
          onclick: () =>
            run(
              () =>
                call("/api/resume", { id: resumeId, ...timeOptions() }).then(
                  (r) => r.lines,
                ),
              clearTime,
            ),
        },
        paused.length === 1 ? `Resume "${paused[0]!.name}"` : "Resume",
      ),
      h("span", { class: "hint" }, "Continue a paused task"),
    ),
    stopId && [
      h("label", {}, "No timer is running. Mark which paused task as done?"),
      choiceList(
        paused.map((t) => taskOption(t, now)),
        stopId,
        (v) => {
          track.stopId = v;
          render();
        },
      ),
    ],
    h(
      "div",
      { class: "row" },
      h(
        "button",
        {
          onclick: () =>
            run(
              () =>
                call("/api/stop", { id: stopId, ...timeOptions() }).then(
                  (r) => r.lines,
                ),
              clearTime,
            ),
        },
        stopId ? "Mark as done" : "Stop",
      ),
      h("span", { class: "hint" }, "Stop the clock and mark the task done"),
    ),
  );

  return h("div", {}, status, start, clock, when);
}

// --- Edit ---

interface EditState {
  query: string;
  original?: Task;
  draft?: Task;
  /** Values being typed; applied to the draft once they pass their checks. */
  name: string;
  projectChoice: string;
  newProject: string;
  rate: string;
  errors: Record<string, string>;
  /** The session whose times are being changed, by index, or "add". */
  sessionEdit?: number | "add";
  sessionStart: string;
  sessionEnd: string;
  sessionError: string;
}

const ed: EditState = {
  query: "",
  name: "",
  projectChoice: "",
  newProject: "",
  rate: "",
  errors: {},
  sessionStart: "",
  sessionEnd: "",
  sessionError: "",
};

function openTask(task: Task) {
  const projects = recentProjects(state!.tasks);
  Object.assign(ed, {
    original: task,
    draft: structuredClone(task),
    name: task.name,
    projectChoice: String(projects.indexOf(task.project)),
    newProject: "",
    rate: task.rate ? formatRate(task.rate) : "",
    errors: {},
    sessionEdit: undefined,
    sessionError: "",
  });
  render();
}

function closeEditor(message: string[]) {
  Object.assign(ed, { original: undefined, draft: undefined, query: "" });
  showOutput(message);
  render();
}

function editView(): Node {
  if (bulk.originals) return bulkEditor(bulk.originals);
  if (!ed.draft || !ed.original) return taskPicker();
  return taskEditor(ed.draft, ed.original);
}

function taskPicker(): Node {
  const tasks = state!.tasks;
  if (!tasks.length)
    return h(
      "section",
      { class: "panel" },
      h("p", {}, "There are no tasks to edit."),
    );
  for (const id of bulk.selected)
    if (!tasks.some((t) => t.id === id)) bulk.selected.delete(id);
  // Only the list and the selection bar are redrawn, so the search box keeps
  // its focus and the list its place.
  const list = h("div", { class: "choices" });
  const bar = h("div", { class: "row" });
  const shownOptions = () => {
    const q = ed.query.trim().toLowerCase();
    return pickOptions(tasks).filter(
      (o) =>
        !q ||
        o.label.toLowerCase().includes(q) ||
        (o.hint ?? "").toLowerCase().includes(q),
    );
  };
  let shown: Option[] = [];
  const editSelected = h("button", {
    onclick: () => openBulk(tasks.filter((t) => bulk.selected.has(t.id))),
  });
  const count = h("span", { class: "hint", "aria-live": "polite" });
  const clear = h(
    "button",
    { onclick: () => selectAll(false, [...bulk.selected]) },
    "Clear selection",
  );
  const all = h("input", {
    type: "checkbox",
    onchange: () =>
      selectAll(
        all.checked,
        shown.map((o) => o.value),
      ),
  });
  bar.append(
    h("label", { class: "check" }, all, "Select all shown"),
    h("span", { style: "flex:1" }),
    count,
    clear,
    editSelected,
  );

  const drawBar = () => {
    const n = bulk.selected.size;
    const hidden = n - shown.filter((o) => bulk.selected.has(o.value)).length;
    all.disabled = !shown.length;
    all.checked = !!shown.length && hidden === n - shown.length;
    all.indeterminate = !all.checked && n > hidden;
    count.textContent =
      n < 2
        ? "Select 2 or more tasks to edit them together"
        : hidden
          ? `${hidden} selected but not shown by this search`
          : "";
    clear.hidden = !n;
    editSelected.textContent = n
      ? `Edit ${plural(n, "selected task")}`
      : "Edit selected tasks";
    editSelected.disabled = n < 2;
    editSelected.classList.toggle("primary", n >= 2);
  };
  const drawList = () => {
    shown = shownOptions();
    list.replaceChildren(
      ...shown.map((o) =>
        h(
          "div",
          { class: "pick" },
          h("input", {
            type: "checkbox",
            "aria-label": `Select ${o.label}, ${o.hint}`,
            checked: bulk.selected.has(o.value),
            onchange: (e: Event) => {
              if ((e.target as HTMLInputElement).checked)
                bulk.selected.add(o.value);
              else bulk.selected.delete(o.value);
              drawBar();
            },
          }),
          h(
            "button",
            {
              type: "button",
              class: "choice",
              onclick: () => openTask(tasks.find((t) => t.id === o.value)!),
            },
            h("span", {}, o.label),
            h("span", { class: "hint" }, o.hint),
          ),
        ),
      ),
    );
    drawBar();
  };
  const selectAll = (on: boolean, ids: string[]) => {
    for (const id of ids) {
      if (on) bulk.selected.add(id);
      else bulk.selected.delete(id);
    }
    [...list.querySelectorAll("input")].forEach(
      (box, i) => (box.checked = bulk.selected.has(shown[i]!.value)),
    );
    drawBar();
  };
  drawList();
  const search = h("input", {
    type: "text",
    placeholder: "Type to search",
    value: ed.query,
    oninput: (e: Event) => {
      ed.query = (e.target as HTMLInputElement).value;
      drawList();
    },
  });
  queueMicrotask(() => search.focus());
  return h(
    "section",
    { class: "panel" },
    h("h2", {}, "Edit which task?"),
    search,
    bar,
    list,
  );
}

// Several tasks at once, as `tt edit --bulk`: everything but the times.

const KEEP = "keep";
const bulk = {
  /** The ids ticked in the list. */
  selected: new Set<string>(),
  /** The tasks being edited, as they were when opened, most recent first. */
  originals: undefined as Task[] | undefined,
  /** The projects to choose from, as they were then: `project` is an index into them. */
  projects: [] as string[],
  name: "",
  /** KEEP, NEW, or an index into `projects`. */
  project: KEEP,
  newProject: "",
  /** KEEP or a Status. */
  status: KEEP,
  /** KEEP, "set" or "remove". */
  rate: KEEP,
  newRate: "",
};

function openBulk(tasks: Task[]) {
  Object.assign(bulk, {
    originals: byRecency(tasks),
    projects: recentProjects(state!.tasks),
    name: "",
    project: KEEP,
    newProject: "",
    status: KEEP,
    rate: KEEP,
    newRate: "",
  });
  $("output").replaceChildren();
  render();
}

/** The changes chosen so far, and what's wrong with them. */
function bulkChanges(): {
  changes: BulkChanges;
  errors: { project: string; rate: string };
} {
  const changes: BulkChanges = {};
  const errors = { project: "", rate: "" };
  if (bulk.name.trim()) changes.name = bulk.name.trim();
  if (bulk.project !== KEEP) {
    const project =
      bulk.project === NEW
        ? bulk.newProject.trim()
        : bulk.projects[Number(bulk.project)];
    if (project) changes.project = project;
    else errors.project = "Project can't be empty";
  }
  if (bulk.status !== KEEP) changes.status = bulk.status as Task["status"];
  if (bulk.rate === "remove") changes.rate = null;
  if (bulk.rate === "set") {
    const rate = bulk.newRate.trim()
      ? parseRate(bulk.newRate)
      : `Type a rate, ${RATE_HINT}`;
    if (typeof rate === "string") errors.rate = rate;
    else changes.rate = rate;
  }
  return { changes, errors };
}

function bulkEditor(originals: Task[]): Node {
  const count = originals.length;
  const head = h("h2");
  const errors = {
    project: h("div", { class: "field-error" }),
    rate: h("div", { class: "field-error" }),
  };
  const newProject = h(
    "div",
    {},
    textField(
      "Project name",
      bulk,
      "newProject",
      { placeholder: "Project" },
      () => sync(),
    ),
  );
  const newRate = h(
    "div",
    {},
    textField(
      [
        `Rate for all (${RATE_HINT}) `,
        h("span", { class: "hint" }, "a flat rate is charged for each task"),
      ],
      bulk,
      "newRate",
      {},
      () => sync(),
    ),
  );
  const actions = h("div", { class: "row" });
  const preview = h("div", { class: "choices" });

  const close = (message: string[], done = false) => {
    bulk.originals = undefined;
    // After cancelling, the selection stays, to try again.
    if (done) bulk.selected.clear();
    closeEditor(message);
  };
  const send = async (url: string, body: object) => {
    for (const b of actions.querySelectorAll("button")) b.disabled = true; // until it's answered
    try {
      const tasks = originals.map(({ id, updatedAt }) => ({ id, updatedAt }));
      close((await call(url, { tasks, ...body })).lines, true);
    } catch (err) {
      showOutput([(err as Error).message], true);
    }
    await refresh();
    sync(); // enables the buttons again, even if the server couldn't be reached
  };
  const remove = async () => {
    if (await ask(`Delete these ${count} tasks and all their time?`))
      await send("/api/delete/bulk", {});
  };

  // Like the editor for one task, only these parts are redrawn while typing.
  const sync = () => {
    const now = new Date();
    const { changes, errors: problems } = bulkChanges();
    const drafts = originals.map((t) => withChanges(t, changes, now));
    head.textContent = bulkSummary(drafts, now);
    errors.project.textContent = problems.project;
    errors.rate.textContent = problems.rate;
    newProject.hidden = bulk.project !== NEW;
    newRate.hidden = bulk.rate !== "set";
    preview.replaceChildren(
      ...drafts
        .flatMap((t) => pickOptions([t], now))
        .map((o, i) =>
          h(
            "div",
            { class: "preview" },
            h("span", {}, o.label),
            h(
              "span",
              { class: "hint" },
              o.hint,
              drafts[i]!.rate && ` · ${formatRate(drafts[i]!.rate)}`,
            ),
          ),
        ),
    );
    const hasErrors = !!(problems.project || problems.rate);
    const changed = hasErrors || changesAny(originals, changes, now);
    actions.replaceChildren(
      ...(changed
        ? [
            h(
              "button",
              {
                class: "primary",
                disabled: hasErrors,
                onclick: () => send("/api/edit/bulk", { changes }),
              },
              "Save changes",
            ),
            h(
              "button",
              { onclick: () => close(["Cancelled. Nothing was changed."]) },
              "Cancel",
            ),
          ]
        : [
            h(
              "button",
              {
                class: "primary",
                onclick: () => close(["Nothing was changed."]),
              },
              "Close",
            ),
            h("span", { class: "hint" }, "nothing changed"),
          ]),
      h("span", { style: "flex:1" }),
      h(
        "button",
        { class: "error", onclick: remove },
        `Delete these ${count} tasks…`,
      ),
    );
  };

  const choose = (
    label: string,
    key: "project" | "status" | "rate",
    options: Option[],
  ) =>
    labelFor(
      label,
      h(
        "select",
        {
          onchange: (e: Event) => {
            bulk[key] = (e.target as HTMLSelectElement).value;
            sync();
          },
        },
        options.map((o) =>
          h(
            "option",
            { value: o.value, selected: o.value === bulk[key] },
            o.label,
          ),
        ),
      ),
    );
  /** "Each keeps its own", with what that is now. */
  const keep = (now = "mixed") => ({
    value: KEEP,
    label: `Each keeps its own (${now})`,
  });

  const fields = h(
    "section",
    { class: "panel" },
    head,
    h(
      "div",
      { class: "grid" },
      h(
        "div",
        {},
        textField(
          "Task name",
          bulk,
          "name",
          { placeholder: keep(inCommon(originals, (t) => t.name)).label },
          () => sync(),
        ),
      ),
      h(
        "div",
        {},
        choose("Project", "project", [
          keep(inCommon(originals, (t) => t.project)),
          ...bulk.projects.map((p, i) => ({ value: String(i), label: p })),
          { value: NEW, label: "New project…" },
        ]),
        newProject,
        errors.project,
      ),
      h(
        "div",
        {},
        choose("Status", "status", [
          keep(inCommon(originals, statusText)),
          {
            value: "done",
            label: `Mark all as done${originals.some(isRunning) ? " (stops the timer)" : ""}`,
          },
          { value: "in_progress", label: "Mark all as in progress" },
        ]),
      ),
      h(
        "div",
        {},
        choose("Billable rate", "rate", [
          keep(ratesText(originals)),
          { value: "set", label: "Set a rate for all…" },
          { value: "remove", label: "Remove the rate from all" },
        ]),
        newRate,
        errors.rate,
      ),
    ),
  );
  sync();
  return h(
    "div",
    {},
    fields,
    h(
      "section",
      { class: "panel" },
      h(
        "h2",
        {},
        "Selected tasks ",
        h("span", { class: "hint" }, "with these changes"),
      ),
      preview,
    ),
    h(
      "section",
      { class: "panel" },
      actions,
      h(
        "p",
        { class: "hint" },
        'Nothing is saved until "Save changes". To change times, edit one task at a time.',
      ),
    ),
  );
}

function taskEditor(draft: Task, original: Task): Node {
  const projects = recentProjects(state!.tasks);
  const set = (changes: Partial<Task>) => {
    ed.draft = { ...ed.draft!, ...changes };
    render();
  };

  // Name, project and rate are applied as they're typed, if they pass. Only
  // the heading, messages and buttons are redrawn, so typing isn't disturbed
  // and a click on "Save changes" right after typing isn't lost.
  const head = h("h2");
  const errors = {
    name: h("div", { class: "field-error" }),
    project: h("div", { class: "field-error" }),
    rate: h("div", { class: "field-error" }),
  };
  const actions = h("div", { class: "row" });
  const sync = () => {
    const d = ed.draft!;
    head.textContent = `${d.name} · ${d.project} · ${statusText(d)} · ${formatElapsed(elapsedMs(d, new Date()))}`;
    for (const [key, el] of Object.entries(errors))
      el.textContent = ed.errors[key] ?? "";
    const changed = editKey(d) !== editKey(original);
    const hasErrors = Object.values(ed.errors).some(Boolean);
    actions.replaceChildren(
      ...([
        changed
          ? h(
              "button",
              { class: "primary", disabled: hasErrors, onclick: save },
              "Save changes",
            )
          : h(
              "button",
              {
                class: "primary",
                onclick: () => closeEditor(["Nothing was changed."]),
              },
              "Close",
            ),
        !changed && h("span", { class: "hint" }, "nothing changed"),
        changed &&
          h(
            "button",
            { onclick: () => closeEditor(["Cancelled. Nothing was changed."]) },
            "Cancel",
          ),
        h("span", { style: "flex:1" }),
        h("button", { class: "error", onclick: remove }, "Delete this task…"),
      ].filter(Boolean) as Node[]),
    );
  };
  const applyName = () => {
    ed.errors.name = ed.name.trim() ? "" : "Name can't be empty";
    if (!ed.errors.name) ed.draft = { ...ed.draft!, name: ed.name.trim() };
    sync();
  };
  const newProject = () =>
    ed.projectChoice === NEW || ed.projectChoice === "-1";
  const applyProject = () => {
    const name = newProject()
      ? ed.newProject.trim()
      : projects[Number(ed.projectChoice)];
    ed.errors.project = name ? "" : "Project can't be empty";
    if (name) ed.draft = { ...ed.draft!, project: name };
    sync();
  };
  const applyRate = () => {
    const rate = ed.rate.trim() ? parseRate(ed.rate) : undefined;
    ed.errors.rate = typeof rate === "string" ? rate : "";
    if (typeof rate !== "string")
      ed.draft = { ...ed.draft!, rate: rate as Rate | undefined };
    sync();
  };

  const projectSelect = h(
    "select",
    {
      onchange: (e: Event) => {
        ed.projectChoice = (e.target as HTMLSelectElement).value;
        applyProject();
        render(); // shows or hides the new project's name
      },
    },
    [
      ...projects.map((p, i) => ({ value: String(i), label: p })),
      { value: NEW, label: "New project…" },
    ].map((o) =>
      h(
        "option",
        {
          value: o.value,
          selected:
            o.value === ed.projectChoice ||
            (o.value === NEW && ed.projectChoice === "-1"),
        },
        o.label,
      ),
    ),
  );

  const save = async () => {
    try {
      const { lines: saved } = await call("/api/edit", { draft: ed.draft });
      closeEditor(saved);
    } catch (err) {
      showOutput([(err as Error).message], true);
    }
    await refresh();
  };
  const remove = async () => {
    if (!(await ask(`Delete "${ed.draft!.name}" and all its time?`))) return;
    try {
      closeEditor(
        (
          await call("/api/delete", {
            id: original.id,
            updatedAt: original.updatedAt,
          })
        ).lines,
      );
    } catch (err) {
      showOutput([(err as Error).message], true);
    }
    await refresh();
  };

  const fields = h(
    "section",
    { class: "panel" },
    head,
    h(
      "div",
      { class: "grid" },
      h(
        "div",
        {},
        textField("Task name", ed, "name", {}, applyName),
        errors.name,
      ),
      h("div", {}, labelFor("Project", projectSelect)),
    ),
    newProject() &&
      textField(
        "Project name",
        ed,
        "newProject",
        { placeholder: "Project" },
        applyProject,
      ),
    errors.project,
    textField(
      `Billable rate (${RATE_HINT}, or empty for none)`,
      ed,
      "rate",
      { placeholder: "none" },
      applyRate,
    ),
    errors.rate,
    h(
      "div",
      { class: "row" },
      draft.status === "done"
        ? h(
            "button",
            {
              onclick: () =>
                set(withStatus(ed.draft!, "in_progress", new Date())),
            },
            "Mark as in progress",
          )
        : h(
            "button",
            { onclick: () => set(withStatus(ed.draft!, "done", new Date())) },
            "Mark as done",
          ),
      draft.status !== "done" &&
        isRunning(draft) &&
        h("span", { class: "hint" }, "stops the timer"),
    ),
  );
  sync();

  const sessions = h(
    "section",
    { class: "panel" },
    h(
      "h2",
      {},
      "Times ",
      h("span", { class: "hint" }, plural(draft.sessions.length, "session")),
    ),
    sessionList(draft),
  );
  return h(
    "div",
    {},
    fields,
    sessions,
    h(
      "section",
      { class: "panel" },
      actions,
      h("p", { class: "hint" }, 'Nothing is saved until "Save changes".'),
    ),
  );
}

function sessionList(draft: Task): Node {
  const sorted = [...draft.sessions].sort(
    (a, b) => Date.parse(a.start) - Date.parse(b.start),
  );
  const now = new Date();
  const setSessions = (sessions: Session[]) => {
    ed.draft = { ...ed.draft!, sessions };
    Object.assign(ed, { sessionEdit: undefined, sessionError: "" });
    render();
  };
  const beginEdit = (i: number | "add") => {
    const s = typeof i === "number" ? sorted[i]! : undefined;
    Object.assign(ed, {
      sessionEdit: i,
      sessionStart: s ? formatDateTime(new Date(s.start)) : "",
      sessionEnd: s?.end ? formatDateTime(new Date(s.end)) : "",
      sessionError: "",
    });
    render();
  };

  /**
   * Checks the typed start, then the end against it, as the CLI asks for
   * them one after the other. A time without a date is on the session's
   * (new) start day. Returns the session, or shows why not.
   */
  const applyEdit = () => {
    const i = ed.sessionEdit!;
    const s = typeof i === "number" ? sorted[i]! : undefined;
    const others = sorted.filter((_, j) => j !== i);
    const fail = (message: string | undefined) => {
      ed.sessionError = message ?? "";
      render();
      return !!message;
    };
    const currentStart = s?.start ?? null;
    const startDay = s ? new Date(s.start) : new Date();
    // The start is checked with the old end (a new session: the same moment).
    const startProblem = timeProblem(
      ed.sessionStart,
      currentStart,
      startDay,
      (start) => ({ start, end: s ? s.end : start }),
      others,
    );
    const start = resolveTime(ed.sessionStart, currentStart, startDay);
    const startMoved = typeof start === "string" && start !== currentStart;
    // Moving the start past the old end is fine if the end moves too.
    if (
      startProblem &&
      !(startMoved && startProblem === "A session can't end before it starts")
    )
      return fail(`Start: ${startProblem}`);
    if (typeof start !== "string") return fail(`Start: ${start.error}`);
    let end: string | null;
    if (!ed.sessionEnd.trim() && s && s.end === null)
      end = null; // still running
    else {
      const currentEnd = s?.end ?? null;
      const problem = timeProblem(
        ed.sessionEnd,
        currentEnd,
        new Date(start),
        (e) => ({ start, end: e }),
        others,
      );
      if (problem) return fail(`End: ${problem}`);
      end = resolveTime(ed.sessionEnd, currentEnd, new Date(start)) as string;
    }
    setSessions(
      typeof i === "number"
        ? sorted.map((o, j) => (j === i ? { start, end } : o))
        : [...sorted, { start, end }],
    );
  };

  const editor = (s: Session | undefined) =>
    h(
      "div",
      { class: "panel", style: "margin:6px 0;padding:8px 10px" },
      h(
        "div",
        { class: "grid" },
        h(
          "div",
          {},
          textField(`Start (${TIME_FORMAT_HINT})`, ed, "sessionStart", {
            placeholder: TIME_FORMAT_HINT,
          }),
        ),
        h(
          "div",
          {},
          textField(
            s && s.end === null
              ? "End (empty: keeps running; a time pauses the timer)"
              : `End (${TIME_FORMAT_HINT})`,
            ed,
            "sessionEnd",
            {
              placeholder: s && s.end === null ? "now" : TIME_FORMAT_HINT,
            },
          ),
        ),
      ),
      ed.sessionError && h("div", { class: "field-error" }, ed.sessionError),
      h(
        "div",
        { class: "row" },
        h("button", { class: "primary", onclick: applyEdit }, "OK"),
        h(
          "button",
          {
            onclick: () =>
              Object.assign(ed, { sessionEdit: undefined, sessionError: "" }) &&
              render(),
          },
          "Back",
        ),
      ),
    );

  return h(
    "div",
    {},
    sorted.map((s, i) =>
      h(
        "div",
        {},
        h(
          "div",
          { class: "row", style: "margin-top:4px" },
          h("span", { class: "mono" }, formatSession(s)),
          h(
            "span",
            { class: "hint" },
            formatElapsed(elapsedMs({ ...draft, sessions: [s] }, now)),
          ),
          h("span", { style: "flex:1" }),
          h(
            "button",
            { onclick: () => beginEdit(i) },
            s.end === null ? "Change times / set an end" : "Change times",
          ),
          h(
            "button",
            {
              onclick: () => {
                if (sorted.length === 1) {
                  ed.sessionError =
                    'A task needs at least one session. To remove the whole task, choose "Delete this task…".';
                  ed.sessionEdit = undefined;
                  return render();
                }
                setSessions(sorted.filter((_, j) => j !== i));
              },
            },
            "Delete this session",
          ),
        ),
        ed.sessionEdit === i && editor(s),
      ),
    ),
    ed.sessionEdit === undefined &&
      ed.sessionError &&
      h("div", { class: "field-error warn" }, ed.sessionError),
    ed.sessionEdit === "add"
      ? editor(undefined)
      : h(
          "div",
          { class: "row" },
          h("button", { onclick: () => beginEdit("add") }, "Add a session…"),
        ),
  );
}

// --- Report ---

const rep = {
  from: undefined as string | undefined,
  to: undefined as string | undefined,
  combined: false,
  error: "",
  output: [] as string[],
};

function reportView(): Node {
  rep.from ??= state!.today;
  rep.to ??= state!.today;
  const show = async () => {
    // The start is checked on its own first, as the CLI's form does.
    const from = rep.from!.trim() ? parseLocalDate(rep.from!) : undefined;
    if (typeof from === "string") {
      rep.error = from;
      return render();
    }
    try {
      rep.output = (
        await call("/api/report", {
          from: rep.from,
          to: rep.to,
          combined: rep.combined,
        })
      ).lines;
      rep.error = "";
    } catch (err) {
      rep.error = (err as Error).message.replace(/^report: /, "");
      rep.output = [];
    }
    render();
  };
  return h(
    "div",
    {},
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Report"),
      h(
        "div",
        { class: "grid" },
        h(
          "div",
          {},
          textField(
            `Start date (${DATE_FORMAT_HINT}, or empty for the first entry)`,
            rep,
            "from",
            {
              placeholder: "first entry",
            },
          ),
        ),
        h(
          "div",
          {},
          textField(`End date (${DATE_FORMAT_HINT})`, rep, "to", {
            placeholder: state!.today,
          }),
        ),
      ),
      h(
        "label",
        {},
        h("input", {
          type: "checkbox",
          checked: rep.combined,
          onchange: (e: Event) =>
            (rep.combined = (e.target as HTMLInputElement).checked),
        }),
        " Combine tasks with the same name and project",
      ),
      rep.error && h("div", { class: "field-error" }, rep.error),
      h(
        "div",
        { class: "row" },
        h("button", { class: "primary", onclick: show }, "Show report"),
      ),
    ),
    rep.output.length > 0 &&
      h("section", { class: "panel" }, lines(rep.output)),
  );
}

// --- Setup ---

const setupForm = {
  info: undefined as SetupInfo | undefined,
  folder: "",
  name: "",
  folderNote: "" as string,
  folderProblem: "",
  error: "",
};
let folderTimer: ReturnType<typeof setTimeout> | undefined;

async function loadSetupInfo() {
  const info = await call<SetupInfo>("/api/setup");
  Object.assign(setupForm, {
    info,
    folder: info.folder,
    name: info.name,
    error: "",
  });
  render();
  void checkFolder();
}

async function checkFolder() {
  const { problem, others } = await call<{
    problem?: string;
    others: string[];
  }>("/api/setup/folder", {
    folder: setupForm.folder,
  });
  setupForm.folderProblem = setupForm.folder.trim() ? (problem ?? "") : "";
  setupForm.folderNote = others.length
    ? `Computers already using this folder: ${others.join(", ")}`
    : "";
  const el = document.getElementById("folder-note");
  el?.replaceChildren(
    setupForm.folderProblem
      ? h("div", { class: "field-error" }, setupForm.folderProblem)
      : "",
    setupForm.folderNote
      ? h("div", { class: "hint" }, setupForm.folderNote)
      : "",
  );
}

function setupView(firstRun: boolean): Node {
  const info = setupForm.info;
  if (!info) {
    void loadSetupInfo();
    return h("p", { class: "hint" }, "Loading…");
  }
  const save = async () => {
    const answers: { reuse?: boolean; copyOld?: boolean } = {};
    for (;;) {
      let result: SetupResult;
      try {
        result = await call<SetupResult>("/api/setup", {
          folder: setupForm.folder,
          name: setupForm.name,
          ...answers,
        });
      } catch (err) {
        setupForm.error = (err as Error).message;
        return render();
      }
      if ("lines" in result) {
        setupForm.info = undefined;
        setupForm.error = "";
        showOutput(result.lines);
        return refresh();
      }
      const yes = await ask(result.message, result.defaultYes);
      if (result.confirm === "reuse" && !yes) {
        setupForm.error = "Choose another name for this computer.";
        return render();
      }
      answers[result.confirm] = yes;
    }
  };
  return h(
    "section",
    { class: "panel" },
    h(
      "h2",
      {},
      firstRun
        ? "Welcome to TinyTime. First, where should your data go?"
        : "Setup",
    ),
    info.warning && h("div", { class: "banner warn" }, info.warning),
    h(
      "p",
      { class: "hint" },
      "This computer writes only to <name>.jsonl in the synced folder, and reads every computer's file there.",
    ),
    textField(
      "Synced folder for TinyTime's data (every computer uses the same one)",
      setupForm,
      "folder",
      { placeholder: info.folderPlaceholder },
      () => {
        clearTimeout(folderTimer);
        folderTimer = setTimeout(checkFolder, 250);
      },
    ),
    h("div", { id: "folder-note" }),
    textField(
      "A name for this computer, different on each one",
      setupForm,
      "name",
    ),
    h(
      "p",
      { class: "hint" },
      "Lowercase letters, digits, - and _, such as laptop.",
    ),
    setupForm.error && h("div", { class: "field-error" }, setupForm.error),
    h(
      "div",
      { class: "row" },
      h("button", { class: "primary", onclick: save }, "Save"),
    ),
    h("p", { class: "hint" }, `Settings file: ${info.configFile}`),
    info.dataDirOverride &&
      h(
        "p",
        { class: "warn" },
        `TT_DATA_DIR is set, so this server uses ${info.dataDirOverride} until it's unset.`,
      ),
  );
}

// --- Prompt and shell setup ---

const SHELL_SETUP = [
  {
    shell: "fish",
    file: "~/.config/fish/config.fish",
    line: "tt init fish | source",
    where: "Right prompt, before anything already there",
  },
  {
    shell: "bash",
    file: "~/.bashrc",
    line: 'eval "$(tt init bash)"',
    where: "Start of the prompt",
  },
  {
    shell: "powershell",
    file: "$PROFILE (notepad $PROFILE; create the file if it doesn't exist)",
    line: 'Invoke-Expression ((& tt init powershell) -join "`n")',
    where: "Start of the prompt",
  },
] as const;

const promptUi = { shell: "fish" as (typeof SHELL_SETUP)[number]["shell"] };

function promptView(): Node {
  const { text, hint } = state!.prompt;
  const chosen = SHELL_SETUP.find((s) => s.shell === promptUi.shell)!;
  return h(
    "div",
    {},
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "tt prompt"),
      // As `tt prompt` run by hand: what a shell prompt would show, and if that's
      // nothing (or "tt?"), why. When it's nothing, the why alone says so.
      text
        ? [
            h("pre", {}, text),
            hint &&
              h(
                "pre",
                { class: "hint", style: "margin-top:8px" },
                hint.trimEnd(),
              ),
          ]
        : h("pre", {}, hint?.trimEnd() || "(nothing)"),
      h(
        "p",
        { class: "hint" },
        "Names longer than 40 characters are cut. If two computers each left a timer running, it shows the newest one and +1.",
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "tt init: show the running task in your shell prompt"),
      h(
        "div",
        { class: "row" },
        SHELL_SETUP.map((s) =>
          h(
            "button",
            {
              class: s.shell === promptUi.shell ? "primary" : "",
              onclick: () => {
                promptUi.shell = s.shell;
                render();
              },
            },
            s.shell === "powershell" ? "PowerShell" : s.shell,
          ),
        ),
      ),
      h(
        "table",
        { class: "kv", style: "margin-top:10px" },
        h(
          "tr",
          {},
          h("td", {}, "Startup file"),
          h("td", { class: "mono" }, chosen.file),
        ),
        h(
          "tr",
          {},
          h("td", {}, "Line to add"),
          h("td", { class: "mono" }, chosen.line),
        ),
        h("tr", {}, h("td", {}, "Where it appears"), h("td", {}, chosen.where)),
      ),
      h("label", {}, `The code that tt init ${chosen.shell} prints`),
      h(
        "pre",
        { class: "panel", style: "margin:0" },
        state!.init[chosen.shell],
      ),
    ),
  );
}

// --- Doctor, bench, help ---

const diag = {
  doctor: "",
  bench: "",
  runs: "30",
  benchError: "",
  running: false,
};

function doctorView(): Node {
  if (!diag.doctor) {
    call<{ text: string }>("/api/doctor")
      .then((r) => {
        diag.doctor = r.text;
        if (tab === "doctor") render();
      })
      .catch((err) => showOutput([(err as Error).message], true));
  }
  const runBench = async () => {
    diag.running = true;
    diag.benchError = "";
    render();
    try {
      diag.bench = (
        await call<{ text: string }>("/api/bench", { runs: diag.runs })
      ).text;
    } catch (err) {
      diag.benchError = (err as Error).message;
    }
    diag.running = false;
    render();
  };
  return h(
    "div",
    {},
    h(
      "section",
      { class: "panel" },
      h(
        "h2",
        {},
        "tt doctor ",
        h(
          "span",
          { class: "hint" },
          "(the server's OS, shell, terminal and paths)",
        ),
      ),
      h("pre", {}, diag.doctor || "Loading…"),
      h(
        "div",
        { class: "row" },
        h(
          "button",
          { onclick: () => ((diag.doctor = ""), render()) },
          "Refresh",
        ),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h(
        "h2",
        {},
        "tt bench ",
        h("span", { class: "hint" }, '(time "tt prompt" startup)'),
      ),
      h(
        "div",
        { class: "row" },
        ...labelFor(
          "Runs",
          h("input", {
            type: "number",
            class: "small",
            min: 1,
            max: 1000,
            value: diag.runs,
            oninput: (e: Event) =>
              (diag.runs = (e.target as HTMLInputElement).value),
          }),
        ),
        h(
          "button",
          { class: "primary", disabled: diag.running, onclick: runBench },
          diag.running ? "Running…" : "Run",
        ),
      ),
      diag.benchError &&
        h("div", { class: "field-error" }, `tt: ${diag.benchError}`),
      diag.bench && h("pre", { style: "margin-top:10px" }, diag.bench),
    ),
  );
}

function helpView(): Node {
  return h(
    "div",
    {},
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Version"),
      h("pre", {}, state!.versionLine),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Commands"),
      h(
        "p",
        { class: "hint" },
        "Track: start, pause, resume, stop, status, --at and --ago. Edit: edit. Report: report. Setup: setup. Prompt: prompt and init. Doctor: doctor and bench. The same data is shared with the tt command below.",
      ),
      h("pre", {}, state!.help),
    ),
  );
}

// --- Start ---

// No top-level await: in the compiled `tt`, `--bytecode` bundles this page as CommonJS too.
void refresh().then(() => {
  // The status and prompt show the time so far; keep them current, as a shell prompt
  // redraw would. Only those parts update, so nothing being typed is lost.
  setInterval(() => {
    if (document.visibilityState === "visible") void refresh(false);
  }, 15_000);
});
