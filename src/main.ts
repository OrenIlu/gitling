import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { getVersion } from "@tauri-apps/api/app";
import { Updater } from "./updater";
import { GardenView, seasonFor, skyTimeFor, streakFrom, weatherIcon, type Weather } from "./garden";

// ------------------------------------------------------------------ types

type Settings = {
  launch_at_startup: boolean;
  hotkey: string;
  fetch_interval: number;
  pull_mode: string;
  editor: string;
  theme: string;
  cozy: boolean;
  auto_update: boolean;
  notified_version: string;
};
type Config = {
  repos: string[];
  groups: RepoGroup[];
  current_repo: string | null;
  mode: "flyout" | "pinned";
  pinned_pos: [number, number] | null;
  settings: Settings;
};
type FileChange = {
  path: string;
  orig_path: string | null;
  letter: string;
  x: string;
  y: string;
  untracked: boolean;
  conflict: boolean;
};
type Status = {
  branch: string | null;
  head_oid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: FileChange[];
  fetched_at: number | null;
  detached: boolean;
  merging: boolean;
};
type Commit = {
  hash: string;
  short: string;
  subject: string;
  author: string;
  email: string;
  time: number;
  body: string;
  unpushed: boolean;
  head: boolean;
};
type Branches = {
  local: { name: string; current: boolean; upstream: string | null }[];
  remote: { name: string; short: string }[];
};
type RepoGroup = { name: string; repos: string[]; collapsed: boolean };
type GitError = { message: string; stderr: string; kind: string };
type GardenStats = {
  commits: number;
  branches: number;
  tags: number;
  authors: number;
  authors_week: number;
  my_recent: number[];
  pushed_today: boolean;
  tagged_today: boolean;
};
type Result = {
  kind: "ok" | "err" | "info";
  text: string;
  detail?: string;
  action?: { label: string; run: () => void };
  expanded?: boolean;
};
type BusyOp = "commit" | "commit-push" | "push" | "pull" | "fetch" | "switch" | "discard" | "merge";

// ------------------------------------------------------------------ state

const S = {
  cfg: null as unknown as Config,
  status: null as Status | null,
  log: [] as Commit[],
  branches: null as Branches | null,
  unchecked: new Set<string>(),
  busy: null as BusyOp | null,
  result: null as Result | null,
  collapsed: false,
  dropdown: null as null | "branch" | "repo",
  confirm: null as null | string, // a file path, or "*" for discard all
  view: "main" as "main" | "settings",
  lastOpFailed: false,
  repoError: null as string | null,
  pendingSwitch: null as null | { name: string; kind: string },
  pendingMerge: null as null | string,
  newBranchMode: false,
  branchSel: 0,
  garden: null as GardenStats | null,
  gardenRepo: null as string | null,
  gardenHead: "",
  gardenAt: 0,
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $("panel");
const msgEl = $<HTMLTextAreaElement>("msg");
const dd = $("dropdown");
const ctx = $("ctx");
let resultTimer: number | undefined;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const repo = () => S.cfg?.current_repo ?? null;
const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const asErr = (e: unknown): GitError =>
  typeof e === "object" && e && "message" in e
    ? (e as GitError)
    : { message: String(e), stderr: "", kind: "other" };

// ------------------------------------------------------------------ helpers

function relTime(sec: number): string {
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 60) return "now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  if (d < 35) return `${Math.floor(d / 7)}w`;
  if (d < 365) return `${Math.floor(d / 30)}mo`;
  return `${Math.floor(d / 365)}y`;
}

function fetchedAgo(sec: number | null): string {
  if (!sec) return "never fetched";
  const s = Date.now() / 1000 - sec;
  if (s < 60) return "fetched just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `fetched ${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `fetched ${h} h ago`;
  return `fetched ${Math.floor(h / 24)} d ago`;
}

const AVATAR_COLORS = ["#7c5cff", "#e8794a", "#2fa36b", "#d6457a", "#3b8fd9", "#c99a1c", "#8e5bd6", "#1f9e9e"];
function avatarColor(email: string): string {
  let h = 2166136261;
  for (const ch of email.toLowerCase()) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return AVATAR_COLORS[(h >>> 0) % AVATAR_COLORS.length];
}
function initials(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

const spinner = `<span class="spin"></span>`;
const SEARCH_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>`;

// ------------------------------------------------------------------ result line

function showResult(r: Result) {
  window.clearTimeout(resultTimer);
  S.result = r;
  if (r.kind !== "err") {
    resultTimer = window.setTimeout(() => {
      S.result = null;
      renderResult();
    }, 4000);
  }
  renderResult();
}

function showError(e: unknown) {
  const err = asErr(e);
  if (err.kind === "needs_merge") {
    showResult({
      kind: "err",
      text: "Pull needs a merge — open in VS Code?",
      detail: err.stderr,
      action: { label: "Open", run: () => openRepoInEditor() },
    });
  } else if (err.kind === "conflict") {
    showResult({
      kind: "err",
      text: err.message,
      detail: err.stderr,
      action: { label: "Open", run: () => openRepoInEditor() },
    });
  } else {
    showResult({ kind: "err", text: err.message || "Something went wrong", detail: err.stderr });
  }
}

function renderResult() {
  const el = $("result-line");
  const r = S.result;
  if (!r) {
    el.innerHTML = "";
    return reportHeight();
  }
  const canExpand = r.kind === "err" && !!r.detail;
  el.innerHTML = `<div class="res ${r.kind} ${r.expanded ? "expanded" : ""}">
    <div class="res-main">
      <span class="res-text" ${canExpand ? `title="Click for details"` : ""}>${esc(r.text)}</span>
      ${r.action ? `<button class="res-act">${esc(r.action.label)}</button>` : ""}
      ${r.kind === "err" ? `<button class="res-x" title="Dismiss">✕</button>` : ""}
    </div>
    ${r.expanded && r.detail ? `<pre>${esc(r.detail)}</pre>` : ""}
  </div>`;
  reportHeight();
}

$("result-line").addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const r = S.result;
  if (!r) return;
  if (t.closest(".res-x")) {
    S.result = null;
    S.lastOpFailed = false;
    renderResult();
    updateTray();
  } else if (t.closest(".res-act")) {
    r.action?.run();
  } else if (t.closest(".res-text") && r.kind === "err" && r.detail) {
    r.expanded = !r.expanded;
    renderResult();
  }
});

// ------------------------------------------------------------------ rendering

function render() {
  renderHeader();
  renderGarden();
  renderStatus();
  renderResult();
  renderChanges();
  renderButtons();
  renderRecent();
  reportHeight();
}

function renderHeader() {
  const r = repo();
  const repoPill = $("repo-pill");
  const branchPill = $("branch-pill");
  repoPill.querySelector(".label")!.textContent = r ? baseName(r) : "Add repository";
  const grp = r ? groupOf(r) : null;
  repoPill.title = r ? (grp ? `${grp.name} · ${r}` : r) : "";
  repoPill.classList.toggle("open", S.dropdown === "repo");
  const st = S.status;
  const bname = st ? (st.detached ? (st.head_oid ?? "").slice(0, 7) || "detached" : st.branch ?? "—") : "—";
  branchPill.querySelector(".label")!.textContent = bname;
  branchPill.title = st?.branch ?? "";
  branchPill.classList.toggle("open", S.dropdown === "branch");
  (branchPill as HTMLButtonElement).disabled = !st;
  branchPill.style.opacity = st ? "" : "0.5";
  const pinned = S.cfg.mode === "pinned";
  $("pin-btn").classList.toggle("active", pinned);
  $("pin-btn").title = pinned ? "Unpin: back to tray flyout" : "Pin: float on top of other windows";
  $("titlebar").hidden = !pinned;
  // Only the pinned window is draggable by its header.
  document.querySelectorAll(".header, .spacer, .view-title").forEach((el) => {
    if (pinned) el.setAttribute("data-tauri-drag-region", "");
    else el.removeAttribute("data-tauri-drag-region");
  });
}

function renderStatus() {
  const el = $("status-line");
  const st = S.status;
  if (!repo()) {
    el.innerHTML = `Add a repository to get started · or drop a folder here`;
    return;
  }
  if (S.repoError) {
    el.innerHTML = `<span class="err">${esc(S.repoError)}</span>`;
    return;
  }
  if (!st) {
    el.innerHTML = `Loading…`;
    return;
  }
  const fetched = `<span class="clickable" data-act="fetch" title="Fetch now">${S.busy === "fetch" ? "fetching…" : fetchedAgo(st.fetched_at)}</span>`;
  if (st.merging) {
    const c = st.files.filter((f) => f.conflict).length;
    el.innerHTML = `<span class="err">Merging${c ? ` · ${plural(c, "conflict")}` : " · ready to commit"}</span> · <span class="clickable" data-act="open-editor">Open</span> · <span class="clickable" data-act="abort-merge">Abort</span>`;
  } else if (st.detached) {
    el.innerHTML = `Detached HEAD at ${esc((st.head_oid ?? "").slice(0, 7))}`;
  } else if (!st.upstream) {
    el.innerHTML = `No upstream · Push will publish branch`;
  } else if (st.ahead === 0 && st.behind === 0) {
    el.innerHTML = `${S.cfg.settings.cozy ? "" : "✓ "}In sync with ${esc(st.upstream)} · ${fetched}`;
  } else {
    const parts: string[] = [];
    if (st.ahead) parts.push(`<span class="ahead">↑${st.ahead}</span>`);
    if (st.behind) parts.push(`<span class="behind">↓${st.behind}</span>`);
    el.innerHTML = `${parts.join("")} · ${fetched}`;
  }
  if (S.cfg.settings.cozy) el.insertAdjacentHTML("afterbegin", `<img class="wx" src="${weatherIcon(weatherKind(st))}" alt="" />`);
}

function weatherKind(st: Status): Weather {
  if (S.lastOpFailed || st.merging || st.files.some((f) => f.conflict)) return "storm";
  if (st.behind) return "rain";
  if (st.files.length) return "cloud";
  return skyTimeFor(new Date()) === "night" ? "moon" : "sun";
}

// ------------------------------------------------------------------ cozy garden

const gardenView = new GardenView($<HTMLCanvasElement>("garden-cv"));
let gardenLoading = false;

async function loadGarden() {
  const r = repo();
  const st = S.status;
  if (!r || !st || !S.cfg.settings.cozy || gardenLoading) return;
  const head = st.head_oid ?? "";
  if (S.gardenRepo === r && S.gardenHead === head && Date.now() - S.gardenAt < 120_000) return;
  gardenLoading = true;
  try {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const g = await invoke<GardenStats>("git_garden", { repo: r, todayStart: Math.floor(midnight.getTime() / 1000) });
    if (r !== repo()) return;
    Object.assign(S, { garden: g, gardenRepo: r, gardenHead: head, gardenAt: Date.now() });
    renderGarden();
  } catch {
    /* the banner keeps its last state */
  } finally {
    gardenLoading = false;
  }
}

function renderGarden() {
  const el = $("garden");
  const r = repo();
  const st = S.status;
  const g = S.garden;
  if (!S.cfg.settings.cozy || !r || !st || !g || S.gardenRepo !== r) {
    if (!el.hidden) {
      el.hidden = true;
      gardenView.stop();
      reportHeight();
    }
    return;
  }
  el.hidden = false;
  const now = new Date();
  const season = seasonFor(now);
  const wet = st.behind > 0 || st.merging || st.files.some((f) => f.conflict);
  const streak = streakFrom(g.my_recent, now);
  gardenView.set(
    {
      seed: baseName(r),
      commits: g.commits,
      branches: g.branches,
      tags: g.tags,
      contributors: g.authors,
      people: g.authors_week,
      streak,
      season,
      time: skyTimeFor(now),
      weather: wet ? "rain" : season === "winter" ? "snow" : "clear",
      bloom: g.pushed_today,
      release: g.tagged_today,
    },
    el.clientWidth || 316,
    4
  );
  if (!document.hidden) gardenView.start();
  $("garden-label").textContent = `${g.commits.toLocaleString()} ${g.commits === 1 ? "leaf" : "leaves"}`;
  const bits = [baseName(r), plural(g.commits, "commit"), `${plural(g.authors_week, "visitor")} this week`];
  if (streak) bits.push(`${streak}-day streak`);
  if (g.pushed_today) bits.push("pushed today");
  if (g.tagged_today) bits.push("tagged today");
  el.title = bits.join(" · ");
  reportHeight();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) gardenView.stop();
  else if (!$("garden").hidden) gardenView.start();
});

$("status-line").addEventListener("click", (e) => {
  const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
  if (act === "fetch") manualFetch();
  else if (act === "open-editor") openRepoInEditor();
  else if (act === "abort-merge") runOp("merge", () => invoke<string>("git_merge_abort", { repo: repo() }));
});

function confirmHtml(label: string, key: string) {
  return `<span class="confirm">${esc(label)} <button class="yes" data-act="confirm-yes" data-key="${esc(key)}" title="Discard">✓</button><button class="no" data-act="confirm-no" title="Cancel">✕</button></span>`;
}

function renderChanges() {
  const el = $("changes");
  if (!repo()) {
    el.innerHTML = "";
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const files = S.status?.files ?? [];
  const n = files.length;
  let head = `<div class="section-head">
    <button class="sec-toggle" data-act="toggle">Changes (${n})</button>
    <span class="spacer"></span>`;
  if (n > 0 && !S.collapsed) {
    head +=
      S.confirm === "*"
        ? confirmHtml(`Discard ${plural(n, "file")}?`, "*")
        : `<button class="link" data-act="discard-all" ${S.busy ? "disabled" : ""}>Discard all</button>`;
  }
  head += `<button class="chev ${S.collapsed ? "collapsed" : ""}" data-act="toggle" title="${S.collapsed ? "Expand" : "Collapse"}">▼</button></div>`;

  let body = "";
  if (!S.collapsed) {
    if (n === 0) {
      body = `<div class="empty">Nothing to commit — working tree clean</div>`;
    } else {
      body = files
        .map((f) => {
          const i = f.path.lastIndexOf("/");
          const dir = i >= 0 ? f.path.slice(0, i + 1) : "";
          const name = i >= 0 ? f.path.slice(i + 1) : f.path;
          const title = f.orig_path ? `${f.orig_path} → ${f.path}` : f.path;
          const actions =
            S.confirm === f.path
              ? confirmHtml("Discard?", f.path)
              : `<button class="discard-btn" data-act="discard" title="Discard changes">↺ Discard</button>`;
          return `<div class="file-row" data-path="${esc(f.path)}">
            <input type="checkbox" class="cb" ${S.unchecked.has(f.path) ? "" : "checked"} />
            <span class="st st-${esc(f.letter)}" title="${statusName(f)}">${esc(f.letter)}</span>
            <span class="fpath" title="${esc(title)} — click to open"><span class="dir">${esc(dir)}</span><span class="fname">${esc(name)}</span></span>
            <span class="row-actions">${actions}</span>
          </div>`;
        })
        .join("");
    }
  }
  el.innerHTML = head + (body && n > 0 && !S.collapsed ? `<div class="file-list">${body}</div>` : body);
}

function statusName(f: FileChange): string {
  return (
    { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", U: "Conflict", "?": "Untracked" } as Record<string, string>
  )[f.letter] ?? f.letter;
}

$("changes").addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
  const row = t.closest<HTMLElement>(".file-row");
  const path = row?.dataset.path;
  const file = S.status?.files.find((f) => f.path === path);
  if (act === "toggle") {
    S.collapsed = !S.collapsed;
    S.confirm = null;
    renderChanges();
    reportHeight();
    return;
  }
  if (act === "discard-all") {
    S.confirm = "*";
    renderChanges();
    return;
  }
  if (act === "discard" && file) {
    S.confirm = file.path;
    renderChanges();
    return;
  }
  if (act === "confirm-no") {
    S.confirm = null;
    renderChanges();
    return;
  }
  if (act === "confirm-yes") {
    const key = t.closest<HTMLElement>("[data-key]")?.dataset.key;
    const files = key === "*" ? S.status?.files ?? [] : S.status?.files.filter((f) => f.path === key) ?? [];
    S.confirm = null;
    if (files.length) discard(files);
    return;
  }
  if (t.classList.contains("cb") && path) {
    const cb = t as HTMLInputElement;
    if (cb.checked) S.unchecked.delete(path);
    else S.unchecked.add(path);
    renderButtons();
    return;
  }
  if (t.closest(".fpath") && path) {
    invoke("open_file", { repo: repo(), path, editor: S.cfg.settings.editor }).catch(showError);
  }
});

function checkedFiles(): FileChange[] {
  return (S.status?.files ?? []).filter((f) => !S.unchecked.has(f.path));
}

function renderButtons() {
  const has = !!repo() && !!S.status;
  $("commit-area").classList.toggle("no-repo", !has);
  const n = checkedFiles().length;
  const commitBtn = $<HTMLButtonElement>("commit-btn");
  const committing = S.busy === "commit" || S.busy === "commit-push";
  const merging = !!S.status?.merging;
  const label = merging ? "Commit merge" : `Commit${n ? " " + n : ""}`;
  commitBtn.innerHTML = committing ? `${spinner} ${label}` : label;
  commitBtn.disabled = !has || !!S.busy || (merging ? false : n === 0 || msgEl.value.trim() === "");
  commitBtn.title = merging
    ? "Conclude the merge (message optional)"
    : n === 0 ? "Nothing selected" : msgEl.value.trim() === "" ? "Type a commit message" : "Commit (Enter)";
  msgEl.placeholder = merging ? "Merge message (optional)" : "Commit message";

  const st = S.status;
  const pullBtn = $<HTMLButtonElement>("pull-btn");
  pullBtn.innerHTML = `${S.busy === "pull" ? spinner : "↓"} Pull${st?.behind ? ` <span class="badge">${st.behind}</span>` : ""}`;
  pullBtn.disabled = !has || !!S.busy || !st?.upstream;
  pullBtn.title = st?.upstream ? `Pull from ${st.upstream} (${pullModeLabel()})` : "No upstream branch";

  const pushBtn = $<HTMLButtonElement>("push-btn");
  const pushing = S.busy === "push" || S.busy === "commit-push";
  pushBtn.innerHTML = `${pushing ? spinner : "↑"} Push${st?.ahead ? ` <span class="badge">${st.ahead}</span>` : ""}`;
  pushBtn.disabled = !has || !!S.busy || !!st?.detached;
  pushBtn.title = st?.upstream ? `Push to ${st.upstream}` : "Publish this branch";
}

function pullModeLabel() {
  return ({ "ff-only": "fast-forward only", merge: "merge", rebase: "rebase" } as Record<string, string>)[
    S.cfg.settings.pull_mode
  ] ?? "fast-forward only";
}

function renderRecent() {
  const el = $("recent");
  if (!repo() || !S.status) {
    el.innerHTML = "";
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const rows = S.log
    .map((c) => {
      const tip = `${c.body || c.subject}\n\n${c.author} <${c.email}>\n${new Date(c.time * 1000).toLocaleString()}\n${c.short}`;
      return `<div class="commit-row" data-short="${esc(c.short)}" title="${esc(tip)}">
        <span class="dot ${c.head ? "head" : ""}"></span>
        <span class="subject">${esc(c.subject)}${c.unpushed ? `<span class="up" title="Not pushed yet">↑</span>` : ""}</span>
        <span class="time">${relTime(c.time)}</span>
        <span class="avatar" style="background:${avatarColor(c.email)}">${esc(initials(c.author))}</span>
      </div>`;
    })
    .join("");
  el.innerHTML = `<div class="section-head">Recent</div>${rows || `<div class="empty">No commits yet</div>`}`;
}

$("recent").addEventListener("click", async (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>(".commit-row");
  const short = row?.dataset.short;
  if (!short) return;
  try {
    await navigator.clipboard.writeText(short);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = short;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  showResult({ kind: "info", text: `Copied ${short}` });
});

// ------------------------------------------------------------------ window size

let lastReported = 0;
let heightQueued = false;
function reportHeight() {
  if (heightQueued) return;
  heightQueued = true;
  requestAnimationFrame(() => {
    heightQueued = false;
    let h = panel.scrollHeight;
    if (!dd.hidden) h = Math.max(h, dd.offsetTop + dd.offsetHeight + 10);
    if (!ctx.hidden) h = Math.max(h, ctx.offsetTop + ctx.offsetHeight + 10);
    h = Math.ceil(h);
    if (h !== lastReported) {
      lastReported = h;
      invoke("set_content_height", { height: h });
    }
  });
}
new ResizeObserver(reportHeight).observe(panel);
new ResizeObserver(reportHeight).observe(dd);

// ------------------------------------------------------------------ data

let refreshing = false;
let refreshAgain = false;
async function refresh() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  try {
    do {
      refreshAgain = false;
      const r = repo();
      if (!r) {
        S.status = null;
        S.log = [];
        S.repoError = null;
        break;
      }
      try {
        const [st, log] = await Promise.all([
          invoke<Status>("git_status", { repo: r }),
          invoke<Commit[]>("git_log", { repo: r }),
        ]);
        if (r !== repo()) {
          refreshAgain = true;
          continue;
        }
        S.status = st;
        S.log = log;
        S.repoError = null;
      } catch (e) {
        S.status = null;
        S.log = [];
        S.repoError = asErr(e).message;
      }
    } while (refreshAgain);
  } finally {
    refreshing = false;
  }
  const paths = new Set((S.status?.files ?? []).map((f) => f.path));
  for (const p of [...S.unchecked]) if (!paths.has(p)) S.unchecked.delete(p);
  if (S.confirm && S.confirm !== "*" && !paths.has(S.confirm)) S.confirm = null;
  if (S.confirm === "*" && paths.size === 0) S.confirm = null;
  render();
  updateTray();
  loadGarden();
}

let lastTrayKey = "";
function updateTray() {
  const st = S.status;
  const r = repo();
  let state = "clean";
  let tooltip = "Gitling — no repository";
  if (r && st) {
    const conflicts = st.files.some((f) => f.conflict) || st.merging;
    if (S.lastOpFailed || conflicts) state = "error";
    else if (st.files.length) state = "changes";
    else if (st.ahead || st.behind) state = "sync";
    const parts = [baseName(r), st.branch ?? "detached"];
    if (st.files.length) parts.push(`${st.files.length} changed`);
    const ab = [st.ahead ? `↑${st.ahead}` : "", st.behind ? `↓${st.behind}` : ""].filter(Boolean).join(" ");
    if (ab) parts.push(ab);
    tooltip = parts.join(" · ");
  } else if (r && S.repoError) {
    state = "error";
    tooltip = `${baseName(r)} · ${S.repoError}`;
  }
  if (updater.available) tooltip += ` · Gitling ${updater.available.version} available`;
  const key = state + tooltip;
  if (key === lastTrayKey) return;
  lastTrayKey = key;
  invoke("set_tray_state", { state, tooltip });
}

async function runOp(op: BusyOp, fn: () => Promise<string | void>) {
  if (S.busy || !repo()) return;
  S.busy = op;
  renderButtons();
  renderChanges();
  if (op === "fetch") renderStatus();
  try {
    const msg = await fn();
    S.lastOpFailed = false;
    if (msg) showResult({ kind: "ok", text: msg });
  } catch (e) {
    S.lastOpFailed = asErr(e).kind !== "busy";
    showError(e);
  } finally {
    S.busy = null;
    S.gardenAt = 0; // commits, pushes and tags change the garden
    await refresh();
  }
}

// ------------------------------------------------------------------ actions

async function doCommit(push: boolean) {
  const message = msgEl.value.trim();
  const files = checkedFiles();
  const merging = !!S.status?.merging;
  if (S.busy || (!merging && (!message || files.length === 0))) return;
  const paths: string[] = [];
  for (const f of files) {
    paths.push(f.path);
    if (f.orig_path) paths.push(f.orig_path);
  }
  await runOp(push ? "commit-push" : "commit", async () => {
    const r = await invoke<string>("git_commit", { repo: repo(), paths, message, push });
    msgEl.value = "";
    autosizeMsg();
    return r;
  });
}

const doPull = () =>
  runOp("pull", () => invoke<string>("git_pull", { repo: repo(), mode: S.cfg.settings.pull_mode }));
const doPush = () => runOp("push", () => invoke<string>("git_push", { repo: repo() }));
const manualFetch = () =>
  runOp("fetch", async () => {
    await invoke("git_fetch", { repo: repo() });
    lastAutoFetch = Date.now();
  });

async function discard(files: FileChange[]) {
  await runOp("discard", async () => {
    await invoke("git_discard", { repo: repo(), files });
    return files.length === 1 ? `↺ Discarded ${baseName(files[0].path)}` : `↺ Discarded ${plural(files.length, "file")}`;
  });
}

function openRepoInEditor() {
  invoke("open_repo_in_editor", { repo: repo(), editor: S.cfg.settings.editor }).catch(showError);
}

$("commit-btn").addEventListener("click", () => doCommit(false));
$("pull-btn").addEventListener("click", () => doPull());
$("push-btn").addEventListener("click", () => doPush());

function autosizeMsg() {
  msgEl.style.height = "auto";
  const max = 18 * 3 + 17;
  msgEl.style.height = Math.min(msgEl.scrollHeight, max) + "px";
  msgEl.style.overflowY = msgEl.scrollHeight > max ? "auto" : "hidden";
  msgEl.parentElement!.classList.toggle("long", msgEl.value.length > 26);
}
msgEl.addEventListener("input", () => {
  autosizeMsg();
  renderButtons();
});
msgEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    doCommit(e.ctrlKey);
  }
});

// ------------------------------------------------------------------ dropdowns

function placeDropdown(anchor: HTMLElement, width: number) {
  const pr = panel.getBoundingClientRect();
  const ar = anchor.getBoundingClientRect();
  const maxLeft = pr.width - width - 8;
  dd.style.width = width + "px";
  dd.style.left = Math.max(8, Math.min(ar.left - pr.left - 8, maxLeft)) + "px";
  dd.style.top = ar.bottom - pr.top + 4 + "px";
}

function closeDropdown() {
  if (!S.dropdown) return;
  S.dropdown = null;
  S.pendingSwitch = null;
  S.pendingMerge = null;
  S.newBranchMode = false;
  dd.hidden = true;
  dd.innerHTML = "";
  hideCtx();
  renderHeader();
  reportHeight();
}

// ----- branch switcher

async function openBranchDropdown() {
  if (!repo() || !S.status) return;
  S.dropdown = "branch";
  S.pendingSwitch = null;
  S.pendingMerge = null;
  S.newBranchMode = false;
  S.branchSel = 0;
  dd.innerHTML = `<div class="dd-search">${SEARCH_SVG}<input id="branch-search" placeholder="Find branch…" spellcheck="false" /></div>
    <div id="branch-list" class="dd-list"><div class="dd-empty">Loading…</div></div>
    <div class="dd-sep"></div>
    <div id="branch-new"></div>`;
  dd.hidden = false;
  placeDropdown($("branch-pill"), 300);
  renderHeader();
  renderBranchNew();
  const search = $<HTMLInputElement>("branch-search");
  search.focus();
  search.addEventListener("input", () => {
    S.branchSel = 0;
    renderBranchList();
  });
  search.addEventListener("keydown", (e) => {
    const items = branchItems();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      S.branchSel = Math.min(S.branchSel + 1, items.length - 1);
      renderBranchList();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      S.branchSel = Math.max(S.branchSel - 1, 0);
      renderBranchList();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const it = items[S.branchSel];
      if (it) chooseBranch(it.name, it.kind);
    }
  });
  reportHeight();
  try {
    S.branches = await invoke<Branches>("git_branches", { repo: repo() });
  } catch (e) {
    S.branches = { local: [], remote: [] };
    showError(e);
  }
  if (S.dropdown === "branch") renderBranchList();
}

function branchItems(): { name: string; kind: string; current: boolean; label: string }[] {
  const q = ($<HTMLInputElement>("branch-search")?.value ?? "").trim().toLowerCase();
  const b = S.branches;
  if (!b) return [];
  const items = [
    ...b.local.map((l) => ({ name: l.name, kind: "local", current: l.current, label: l.name })),
    ...b.remote.map((r) => ({ name: r.name, kind: "remote", current: false, label: r.name })),
  ];
  return q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items;
}

function renderBranchList() {
  const list = $("branch-list");
  if (!list) return;
  if (S.pendingSwitch) {
    const n = S.status?.files.length ?? 0;
    const target = S.pendingSwitch.kind === "remote" ? S.pendingSwitch.name.split("/").slice(1).join("/") : S.pendingSwitch.name;
    list.innerHTML = `<div class="dd-warn">
      <div class="t">You have ${plural(n, "uncommitted change")}</div>
      <div class="d">Switch to <b>${esc(target)}</b> and bring them along? Git will refuse if they conflict.</div>
      <div class="btns">
        <button class="btn primary sm" data-act="bring">Bring changes</button>
        <button class="btn sm" data-act="cancel-switch">Cancel</button>
      </div></div>`;
    reportHeight();
    return;
  }
  if (S.pendingMerge) {
    const cur = S.status?.branch ?? "HEAD";
    const n = S.status?.files.length ?? 0;
    list.innerHTML = `<div class="dd-warn">
      <div class="t merge-t">Merge into ${esc(cur)}?</div>
      <div class="d">Merge <b>${esc(S.pendingMerge)}</b> into <b>${esc(cur)}</b>.${
        n ? ` You have ${plural(n, "uncommitted change")}; git will refuse if they overlap.` : ""
      } Conflicts can be resolved in your editor or aborted.</div>
      <div class="btns">
        <button class="btn primary sm" data-act="do-merge">Merge</button>
        <button class="btn sm" data-act="cancel-merge">Cancel</button>
      </div></div>`;
    reportHeight();
    return;
  }
  if (!S.branches) return;
  const items = branchItems();
  if (items.length === 0) {
    list.innerHTML = `<div class="dd-empty">No matching branches</div>`;
  } else {
    list.innerHTML = items
      .map(
        (it, i) => `<button class="dd-item ${it.current ? "active" : ""} ${it.kind === "remote" ? "dim" : ""} ${
          i === S.branchSel ? "sel" : ""
        }" data-branch="${esc(it.name)}" data-kind="${it.kind}" title="${it.kind === "remote" ? "Create a local tracking branch" : esc(it.name)}">
          <span class="ck">${it.current ? "✓" : ""}</span><span class="nm">${esc(it.label)}</span>${
            it.current || !S.status?.branch
              ? ""
              : `<span class="merge-btn" data-act="merge" title="Merge ${esc(it.name)} into ${esc(S.status.branch)}">⤵ Merge</span>`
          }</button>`
      )
      .join("");
    list.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
  }
  reportHeight();
}

function renderBranchNew() {
  const el = $("branch-new");
  if (!el) return;
  const cur = S.status?.branch ?? "HEAD";
  if (S.newBranchMode) {
    el.innerHTML = `<div class="dd-new"><span>+</span><input id="new-branch" class="dd-input" placeholder="new-branch-name" spellcheck="false" /></div>`;
    const input = $<HTMLInputElement>("new-branch");
    input.focus();
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const name = input.value.trim().replace(/\s+/g, "-");
        if (!name) return;
        closeDropdown();
        runOp("switch", () => invoke<string>("git_switch", { repo: repo(), name, kind: "new" }));
      } else if (e.key === "Escape") {
        e.stopPropagation();
        S.newBranchMode = false;
        renderBranchNew();
        $<HTMLInputElement>("branch-search")?.focus();
      }
    });
  } else {
    el.innerHTML = `<button class="dd-item accent" data-act="new-branch">+ New branch from ${esc(cur)}…</button>`;
  }
  reportHeight();
}

function chooseBranch(name: string, kind: string) {
  const cur = S.branches?.local.find((l) => l.current)?.name;
  if (kind === "local" && name === cur) return closeDropdown();
  if ((S.status?.files.length ?? 0) > 0 && !S.pendingSwitch) {
    S.pendingSwitch = { name, kind };
    renderBranchList();
    return;
  }
  closeDropdown();
  runOp("switch", () => invoke<string>("git_switch", { repo: repo(), name, kind }));
}

// ----- repo switcher

function openRepoDropdown() {
  S.dropdown = "repo";
  const cur = repo();
  const row = (r: string, inGroup: boolean) =>
    `<button class="dd-item two ${r === cur ? "active" : ""} ${inGroup ? "in-group" : ""}" data-repo="${esc(r)}" title="Right-click to move to a group or remove">
        <span class="ck">${r === cur ? "✓" : ""}</span>
        <span class="stack"><span class="nm">${esc(baseName(r))}</span><span class="sub">${esc(r)}</span></span></button>`;
  const grouped = new Set(S.cfg.groups.flatMap((g) => g.repos));
  let items = S.cfg.repos.filter((r) => !grouped.has(r)).map((r) => row(r, false)).join("");
  S.cfg.groups.forEach((g, gi) => {
    const holdsCur = !!cur && g.repos.includes(cur);
    items += `<button class="dd-group ${holdsCur && g.collapsed ? "holds" : ""}" data-group="${gi}" title="Click to ${g.collapsed ? "expand" : "collapse"} · right-click for options">
        <span class="caret">${g.collapsed ? "▸" : "▾"}</span><span class="nm">${esc(g.name)}</span><span class="cnt">${g.repos.length}</span></button>`;
    // A collapsed group still shows the repo you're in.
    const shown = g.collapsed ? g.repos.filter((r) => r === cur) : g.repos;
    items += shown.map((r) => row(r, true)).join("");
    if (!g.collapsed && !g.repos.length) items += `<div class="dd-empty in-group">Empty · right-click a repo to move it here</div>`;
  });
  dd.innerHTML = `<div class="dd-list">${items || `<div class="dd-empty">No repositories yet</div>`}</div>
    <div class="dd-sep"></div>
    <button class="dd-item accent" data-act="add-repo">+ Add repository…</button>`;
  dd.hidden = false;
  placeDropdown($("repo-pill"), 300);
  renderHeader();
  reportHeight();
}

// ----- repo groups

function groupOf(r: string) {
  return S.cfg.groups.find((g) => g.repos.includes(r)) ?? null;
}

function persistGroups() {
  invoke("set_groups", { groups: S.cfg.groups });
  if (S.dropdown === "repo") openRepoDropdown();
  else renderHeader();
}

function moveToGroup(r: string, gi: number | null) {
  for (const g of S.cfg.groups) g.repos = g.repos.filter((x) => x !== r);
  if (gi !== null && S.cfg.groups[gi]) S.cfg.groups[gi].repos.push(r);
  persistGroups();
}

let ctxRepo: string | null = null;
let ctxGroup = -1;

function repoCtxHtml(r: string) {
  const g = groupOf(r);
  const moves = S.cfg.groups
    .map((x, gi) => `<button data-move-to="${gi}" ${x === g ? "disabled" : ""}>${x === g ? "✓ " : ""}${esc(x.name)}</button>`)
    .join("");
  return `<div class="ctx-label">Move to group</div>${moves}
    <button data-ctx="new-group">+ New group…</button>
    ${g ? `<button data-move-to="-1">No group</button>` : ""}
    <div class="ctx-sep"></div>
    <button data-ctx="remove">Remove from list</button>`;
}

function groupCtxHtml(gi: number) {
  const last = S.cfg.groups.length - 1;
  return `<button data-ctx="rename">Rename…</button>
    ${gi > 0 ? `<button data-ctx="up">Move up</button>` : ""}
    ${gi < last ? `<button data-ctx="down">Move down</button>` : ""}
    <div class="ctx-sep"></div>
    <button data-ctx="delete-group" title="Its repos stay in the list, ungrouped">Delete group</button>`;
}

/** Turns the open context menu into a one-line name input. */
function ctxNameInput(initial: string, onDone: (name: string) => void) {
  ctx.innerHTML = `<input class="dd-input ctx-input" placeholder="Group name" spellcheck="false" maxlength="40" />`;
  const input = ctx.querySelector<HTMLInputElement>("input")!;
  input.value = initial;
  input.focus();
  input.select();
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const name = input.value.trim();
      hideCtx();
      if (name) onDone(name);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      hideCtx();
    }
  });
  reportHeight();
}

function showCtx(x: number, y: number, html: string) {
  const pr = panel.getBoundingClientRect();
  ctx.innerHTML = html;
  ctx.hidden = false;
  const w = ctx.offsetWidth;
  ctx.style.left = Math.min(x - pr.left, pr.width - w - 6) + "px";
  // Open upward when it would run past the bottom of the panel.
  const top = y - pr.top;
  ctx.style.top = (top + ctx.offsetHeight > pr.height - 6 ? Math.max(6, top - ctx.offsetHeight) : top) + "px";
  reportHeight();
}
function hideCtx() {
  ctx.hidden = true;
  ctx.innerHTML = "";
}

dd.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
  if (act === "new-branch") {
    S.newBranchMode = true;
    renderBranchNew();
    return;
  }
  if (act === "bring" && S.pendingSwitch) {
    const { name, kind } = S.pendingSwitch;
    closeDropdown();
    runOp("switch", () => invoke<string>("git_switch", { repo: repo(), name, kind }));
    return;
  }
  if (act === "merge") {
    const b = t.closest<HTMLElement>("[data-branch]");
    if (b) {
      S.pendingMerge = b.dataset.branch!;
      S.pendingSwitch = null;
      renderBranchList();
    }
    return;
  }
  if (act === "do-merge" && S.pendingMerge) {
    const branch = S.pendingMerge;
    closeDropdown();
    runOp("merge", () => invoke<string>("git_merge", { repo: repo(), branch }));
    return;
  }
  if (act === "cancel-merge") {
    S.pendingMerge = null;
    renderBranchList();
    return;
  }
  if (act === "cancel-switch") {
    S.pendingSwitch = null;
    renderBranchList();
    return;
  }
  if (act === "add-repo") {
    closeDropdown();
    pickRepo();
    return;
  }
  const gh = t.closest<HTMLElement>("[data-group]");
  if (gh) {
    const g = S.cfg.groups[+gh.dataset.group!];
    if (g) {
      g.collapsed = !g.collapsed;
      persistGroups();
    }
    return;
  }
  const b = t.closest<HTMLElement>("[data-branch]");
  if (b) return chooseBranch(b.dataset.branch!, b.dataset.kind!);
  const r = t.closest<HTMLElement>("[data-repo]");
  if (r) {
    closeDropdown();
    switchRepo(r.dataset.repo!);
  }
});

dd.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  const r = t.closest<HTMLElement>("[data-repo]");
  const g = t.closest<HTMLElement>("[data-group]");
  if (!r && !g) return;
  e.preventDefault();
  ctxRepo = r ? r.dataset.repo! : null;
  ctxGroup = g ? +g.dataset.group! : -1;
  showCtx(e.clientX, e.clientY, ctxRepo ? repoCtxHtml(ctxRepo) : groupCtxHtml(ctxGroup));
});

ctx.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
  if (!b || b.disabled) return;
  const r = ctxRepo;
  const gi = ctxGroup;
  const groups = S.cfg.groups;
  if (b.dataset.moveTo !== undefined && r) {
    const to = +b.dataset.moveTo;
    hideCtx();
    return moveToGroup(r, to < 0 ? null : to);
  }
  switch (b.dataset.ctx) {
    case "remove":
      hideCtx();
      if (r) removeRepo(r);
      return;
    case "new-group":
      return ctxNameInput("", (name) => {
        const at = groups.findIndex((g) => g.name.toLowerCase() === name.toLowerCase());
        if (at < 0) groups.push({ name, repos: [], collapsed: false });
        if (r) moveToGroup(r, at < 0 ? groups.length - 1 : at);
      });
    case "rename":
      return ctxNameInput(groups[gi]?.name ?? "", (name) => {
        if (!groups[gi]) return;
        groups[gi].name = name;
        persistGroups();
      });
    case "up":
    case "down": {
      const j = b.dataset.ctx === "up" ? gi - 1 : gi + 1;
      hideCtx();
      if (groups[gi] && groups[j]) {
        [groups[gi], groups[j]] = [groups[j], groups[gi]];
        persistGroups();
      }
      return;
    }
    case "delete-group":
      hideCtx();
      if (groups[gi]) {
        const name = groups[gi].name;
        groups.splice(gi, 1);
        persistGroups();
        showResult({ kind: "info", text: `Deleted the group ${name} (its repos stay in the list)` });
      }
      return;
  }
});

$("repo-pill").addEventListener("click", () => (S.dropdown === "repo" ? closeDropdown() : (closeDropdown(), openRepoDropdown())));
$("branch-pill").addEventListener("click", () =>
  S.dropdown === "branch" ? closeDropdown() : (closeDropdown(), openBranchDropdown())
);

document.addEventListener("mousedown", (e) => {
  const t = e.target as HTMLElement;
  if (!ctx.hidden && !ctx.contains(t)) hideCtx();
  if (S.dropdown && !dd.contains(t) && !t.closest("#repo-pill, #branch-pill") && !ctx.contains(t)) closeDropdown();
});

// ------------------------------------------------------------------ repos

function persistRepos() {
  invoke("set_repos", { repos: S.cfg.repos, current: S.cfg.current_repo });
}

function switchRepo(path: string | null) {
  S.cfg.current_repo = path;
  S.status = null;
  S.log = [];
  S.branches = null;
  S.unchecked.clear();
  S.confirm = null;
  S.result = null;
  S.lastOpFailed = false;
  persistRepos();
  invoke("watch_repo", { repo: path });
  render();
  refresh();
}

async function addRepo(path: string) {
  try {
    const top = await invoke<string>("check_repo", { path });
    const existing = S.cfg.repos.find((r) => r.toLowerCase() === top.toLowerCase());
    if (!existing) S.cfg.repos.push(top);
    switchRepo(existing ?? top);
    showResult({ kind: "ok", text: existing ? `${baseName(top)} is already in the list` : `✓ Added ${baseName(top)}` });
  } catch (e) {
    showError(e);
  }
}

function removeRepo(path: string) {
  S.cfg.repos = S.cfg.repos.filter((r) => r !== path);
  if (groupOf(path)) {
    for (const g of S.cfg.groups) g.repos = g.repos.filter((r) => r !== path);
    invoke("set_groups", { groups: S.cfg.groups });
  }
  if (S.cfg.current_repo === path) {
    closeDropdown();
    switchRepo(S.cfg.repos[0] ?? null);
  } else {
    persistRepos();
    if (S.dropdown === "repo") openRepoDropdown();
  }
  showResult({ kind: "info", text: `Removed ${baseName(path)} from the list (nothing was deleted)` });
}

async function pickRepo() {
  await invoke("set_suppress_blur", { on: true });
  try {
    const picked = await openDialog({ directory: true, multiple: false, title: "Choose a git repository" });
    if (typeof picked === "string") await addRepo(picked);
  } catch (e) {
    showError(e);
  } finally {
    await invoke("set_suppress_blur", { on: false });
  }
}

getCurrentWebview().onDragDropEvent((ev) => {
  const p = ev.payload;
  if (p.type === "enter" || p.type === "over") panel.classList.add("dragging");
  else panel.classList.remove("dragging");
  if (p.type === "drop") for (const path of p.paths) addRepo(path);
});

// ------------------------------------------------------------------ pin / mode

$("pin-btn").addEventListener("click", async () => {
  const mode = S.cfg.mode === "pinned" ? "flyout" : "pinned";
  S.cfg.mode = mode;
  closeDropdown();
  renderHeader();
  await invoke("set_mode", { mode });
  applyTheme();
  reportHeight();
});
$("tb-min").addEventListener("click", () => invoke("minimize_window"));
$("tb-close").addEventListener("click", () => invoke("hide_window"));

// ------------------------------------------------------------------ settings

function showSettings() {
  closeDropdown();
  S.view = "settings";
  const s = S.cfg.settings;
  $<HTMLInputElement>("set-launch").checked = s.launch_at_startup;
  $<HTMLInputElement>("set-hotkey").value = s.hotkey || "None";
  $<HTMLSelectElement>("set-fetch").value = String(s.fetch_interval);
  $<HTMLSelectElement>("set-pull").value = s.pull_mode;
  $<HTMLInputElement>("set-editor").value = s.editor;
  $<HTMLSelectElement>("set-theme").value = s.theme;
  $<HTMLInputElement>("set-cozy").checked = s.cozy;
  $<HTMLInputElement>("set-auto-update").checked = s.auto_update;
  renderUpdate();
  $("set-note").textContent = "";
  $("main-view").hidden = true;
  $("settings-view").hidden = false;
  reportHeight();
}
function hideSettings() {
  S.view = "main";
  $("settings-view").hidden = true;
  $("main-view").hidden = false;
  render();
}

async function saveSettings(patch: Partial<Settings>) {
  S.cfg.settings = { ...S.cfg.settings, ...patch };
  $("set-note").textContent = "";
  try {
    await invoke("save_settings", { settings: S.cfg.settings });
  } catch (e) {
    $("set-note").textContent = `Could not register hotkey: ${asErr(e).message}`;
  }
  if ("theme" in patch) applyTheme();
  if ("cozy" in patch) {
    S.gardenAt = 0;
    loadGarden();
  }
  renderButtons();
}

$("settings-btn").addEventListener("click", () => (S.view === "settings" ? hideSettings() : showSettings()));
$("settings-back").addEventListener("click", hideSettings);
$<HTMLInputElement>("set-launch").addEventListener("change", (e) =>
  saveSettings({ launch_at_startup: (e.target as HTMLInputElement).checked })
);
$<HTMLSelectElement>("set-fetch").addEventListener("change", (e) =>
  saveSettings({ fetch_interval: Number((e.target as HTMLSelectElement).value) })
);
$<HTMLSelectElement>("set-pull").addEventListener("change", (e) =>
  saveSettings({ pull_mode: (e.target as HTMLSelectElement).value })
);
$<HTMLSelectElement>("set-theme").addEventListener("change", (e) =>
  saveSettings({ theme: (e.target as HTMLSelectElement).value })
);
$<HTMLInputElement>("set-editor").addEventListener("change", (e) =>
  saveSettings({ editor: (e.target as HTMLInputElement).value.trim() || "code" })
);
$<HTMLInputElement>("set-auto-update").addEventListener("change", (e) => {
  const on = (e.target as HTMLInputElement).checked;
  saveSettings({ auto_update: on });
  if (on) updater.check();
});
$("check-update").addEventListener("click", () => updater.check(true));
$<HTMLInputElement>("set-cozy").addEventListener("change", (e) =>
  saveSettings({ cozy: (e.target as HTMLInputElement).checked })
);
$("quit-btn").addEventListener("click", () => invoke("quit_app"));

// hotkey recorder
const hk = $<HTMLInputElement>("set-hotkey");
let recording = false;
hk.addEventListener("click", () => {
  recording = true;
  hk.classList.add("recording");
  hk.value = "Press keys…";
});
hk.addEventListener("blur", () => {
  if (!recording) return;
  recording = false;
  hk.classList.remove("recording");
  hk.value = S.cfg.settings.hotkey || "None";
});
hk.addEventListener("keydown", (e) => {
  if (!recording) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === "Escape") return hk.blur();
  if (e.key === "Backspace" || e.key === "Delete") {
    recording = false;
    hk.classList.remove("recording");
    hk.value = "None";
    saveSettings({ hotkey: "" });
    return;
  }
  if (["Control", "Shift", "Alt", "Meta", "OS"].includes(e.key)) return;
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Win");
  if (mods.length === 0) return;
  let key = e.code;
  if (key.startsWith("Key")) key = key.slice(3);
  else if (key.startsWith("Digit")) key = key.slice(5);
  const combo = [...mods, key].join("+");
  recording = false;
  hk.classList.remove("recording");
  hk.value = combo;
  saveSettings({ hotkey: combo });
});

// ------------------------------------------------------------------ theme

const mq = window.matchMedia("(prefers-color-scheme: dark)");
async function applyTheme() {
  const t = S.cfg.settings.theme;
  const dark = t === "dark" || (t !== "light" && mq.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const vib = await invoke<boolean>("apply_theme", { dark }).catch(() => false);
  document.documentElement.classList.toggle("solid", !vib);
}
mq.addEventListener("change", () => {
  applyTheme();
  lastTrayKey = ""; // taskbar theme may have changed too
  updateTray();
});

// ------------------------------------------------------------------ global keys / misc

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!ctx.hidden) return hideCtx();
  if (S.confirm) {
    S.confirm = null;
    return renderChanges();
  }
  if (S.dropdown) return closeDropdown();
  if (S.view === "settings") return hideSettings();
  if (S.cfg.mode === "flyout") invoke("hide_window");
});

document.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest("input, textarea, pre")) e.preventDefault();
});

// background fetch
let lastAutoFetch = 0;
setInterval(async () => {
  const mins = S.cfg?.settings.fetch_interval ?? 0;
  const r = repo();
  if (!mins || !r || S.busy || !S.status?.upstream) return;
  if (Date.now() - lastAutoFetch < mins * 60_000) return;
  lastAutoFetch = Date.now();
  S.busy = "fetch";
  renderButtons();
  try {
    await invoke("git_fetch", { repo: r });
  } catch {
    /* background fetch errors are silent */
  } finally {
    S.busy = null;
    refresh();
  }
}, 15_000);

// keep "fetched N min ago" / relative times fresh
setInterval(() => {
  if (S.view === "main") {
    renderStatus();
    renderRecent();
    renderGarden(); // sky time and season follow the clock
    loadGarden();
  }
}, 30_000);

// ------------------------------------------------------------------ updates

const updater = new Updater({
  notifiedVersion: () => S.cfg.settings.notified_version,
  markNotified: (v) => saveSettings({ notified_version: v }),
  changed: () => {
    renderUpdate();
    lastTrayKey = "";
    updateTray();
  },
});

function renderUpdate() {
  const bar = $("update-bar");
  const u = updater.available;
  const wasHidden = bar.hidden;
  bar.hidden = !updater.showBanner;
  if (u && !bar.hidden) {
    const v = esc(u.version);
    if (updater.phase === "downloading")
      bar.innerHTML = `<span class="msg">Downloading Gitling ${v}… ${Math.round(updater.progress * 100)}%</span>
        <span class="bar"><span style="width:${Math.round(updater.progress * 100)}%"></span></span>`;
    else if (updater.phase === "installing") bar.innerHTML = `<span class="msg">Installing Gitling ${v}… it will reopen</span>`;
    else if (updater.phase === "error")
      bar.innerHTML = `<span class="msg err" title="${esc(updater.error)}">Update failed</span>
        <button class="btn sm primary" data-upd="install">Retry</button><button class="upd-x" data-upd="later" title="Hide">✕</button>`;
    else
      bar.innerHTML = `<span class="msg">✨ Gitling ${v} is available</span>
        <button class="btn sm primary" data-upd="install">Update</button><button class="upd-x" data-upd="later" title="Not now">✕</button>`;
  }
  const busy = updater.phase === "checking" || updater.phase === "downloading" || updater.phase === "installing";
  $<HTMLButtonElement>("check-update").disabled = busy;
  $("update-note").textContent = updater.note ? ` · ${updater.note}` : "";
  if (wasHidden !== bar.hidden || !bar.hidden) reportHeight();
}

$("update-bar").addEventListener("click", (e) => {
  const act = (e.target as HTMLElement).closest<HTMLElement>("[data-upd]")?.dataset.upd;
  if (act === "install") updater.install();
  else if (act === "later") updater.dismiss();
});

function autoCheckUpdates() {
  if (import.meta.env.DEV || !S.cfg.settings.auto_update) return;
  updater.check();
}

// ------------------------------------------------------------------ boot

async function boot() {
  S.cfg = await invoke<Config>("get_config");
  // Drop group entries for repos that left the list.
  for (const g of S.cfg.groups) g.repos = g.repos.filter((r) => S.cfg.repos.includes(r));
  if (S.cfg.current_repo && !S.cfg.repos.includes(S.cfg.current_repo)) S.cfg.current_repo = S.cfg.repos[0] ?? null;
  if (!S.cfg.current_repo && S.cfg.repos.length) S.cfg.current_repo = S.cfg.repos[0];
  $("config-path").textContent = await invoke<string>("config_path");
  await applyTheme();
  render();
  invoke("watch_repo", { repo: repo() });
  await refresh();

  await listen<string>("repo-changed", (e) => {
    if (e.payload === repo() && !S.busy) refresh();
  });
  await listen("window-shown", () => {
    panel.classList.remove("enter");
    void panel.offsetWidth;
    panel.classList.add("enter");
    refresh();
  });
  getVersion().then((v) => ($("app-version").textContent = `v${v}`));
  setTimeout(autoCheckUpdates, 10_000);
  setInterval(autoCheckUpdates, 30 * 60_000); // checks at most every 6 hours

  await listen<string>("tray-action", (e) => {
    if (e.payload === "pull") doPull();
    else if (e.payload === "push") doPush();
    else if (e.payload === "settings") showSettings();
  });
}

boot();
