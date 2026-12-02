import { config } from "./config.js";
import type { JobRow } from "./db.js";
import { CATEGORIES, type JobAnalysis, type ScoreResult } from "./jev.js";
import type { VollnaClientDetails, VollnaProject } from "./vollna.js";

const esc = (v: unknown): string =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const CATEGORY_NAMES: Record<string, string> = {
  web_frontend: "Frontend",
  web_fullstack: "Backend / Full-stack",
  mobile: "Mobile",
  ai_ml: "AI / ML",
  data: "Data",
  devops_cloud: "DevOps / Cloud",
  automation_scraping: "Automation / Scraping",
  cms_ecommerce: "CMS / E-commerce",
  blockchain: "Blockchain",
  desktop_embedded: "Desktop / Embedded",
  qa_testing: "QA / Testing",
  other_software: "Other software",
  not_software: "Not software",
};

const catName = (c: string | null | undefined) => (c ? (CATEGORY_NAMES[c] ?? c) : "");

function toMs(iso: string | null): number {
  if (!iso) return NaN;
  // SQLite datetime('now') is "YYYY-MM-DD HH:MM:SS" in UTC.
  return Date.parse(iso.includes("T") || iso.endsWith("Z") ? iso : iso.replace(" ", "T") + "Z");
}

function ago(iso: string | null): string {
  const t = toMs(iso);
  if (Number.isNaN(t)) return iso ?? "";
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

function money(v: unknown): string {
  const n = typeof v === "string" ? Number(v) : (v as number);
  if (v == null || v === "" || Number.isNaN(n)) return "—";
  return n >= 1000 ? `$${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `$${Math.round(n)}`;
}

function parse<T>(json: string | null): T | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/** Escapes text and wraps case-insensitive matches of the search terms in <mark>. */
function highlight(text: string, q?: string): string {
  if (!q) return esc(text);
  const terms = q
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!terms.length) return esc(text);
  const re = new RegExp(`(${terms.join("|")})`, "gi");
  return text
    .split(re)
    .map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)))
    .join("");
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#1a1d23;--muted:#667085;--line:#eaecf0;--hover:#f9fafb;--accent:#2f6fed;--good:#12b76a;--mid:#f79009;--bad:#f04438;--mark:#fdf0b5;--up:#14a800;--nonsw:#fff1f0;--nonsw-hover:#ffe4e1}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#e6e8ec;--muted:#98a2b3;--line:#262b35;--hover:#1d212a;--accent:#6b9bff;--mark:#5c4d12;--nonsw:#3a1d1f;--nonsw-hover:#47232a}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink)}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
mark{background:var(--mark);color:inherit;border-radius:3px;padding:0 2px}
header{background:var(--card);border-bottom:1px solid var(--line)}
.wrap{max-width:1100px;margin:0 auto;padding:16px 20px}
header .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px}
header h1{font-size:18px;margin:0}header h1 a{color:var(--ink)}
.muted{color:var(--muted)}.small{font-size:13px}
form.filters{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}
form.filters input,form.filters select,form.filters button{font:inherit;padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink)}
form.filters input[type=search]{flex:1;min-width:200px}
form.filters button{background:var(--accent);color:#fff;border-color:var(--accent);cursor:pointer}
form.filters label{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:12px}
.card h2{font-size:17px;margin:0 0 8px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.chip{font-size:12px;padding:2px 9px;border-radius:999px;background:var(--bg);border:1px solid var(--line)}
.chip.cat{background:var(--accent);color:#fff;border-color:var(--accent)}
.chip.warn{background:var(--bad);color:#fff;border-color:var(--bad)}
.chip.pending{border-style:dashed}
.desc{white-space:pre-wrap;word-wrap:break-word}
.scores{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:10px 0 2px}
.score .lbl{font-size:12px;color:var(--muted);display:flex;justify-content:space-between}
.bar{height:6px;border-radius:3px;background:var(--line);overflow:hidden;margin-top:3px}
.bar>span{display:block;height:100%}
.grid2{display:grid;grid-template-columns:1fr 320px;gap:16px}@media(max-width:860px){.grid2{grid-template-columns:1fr}}
table.kv{width:100%;border-collapse:collapse;font-size:14px}table.kv td{padding:5px 0;border-bottom:1px solid var(--line);vertical-align:top}table.kv td:first-child{color:var(--muted);width:48%}
h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:0 0 8px}
.pager{display:flex;justify-content:space-between;margin:16px 0 40px}
.btn{display:inline-block;padding:8px 14px;border-radius:8px;background:var(--accent);color:#fff}.btn:hover{text-decoration:none;opacity:.9}
.live{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)}
.live::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--muted)}
.live.on::before{background:var(--good);box-shadow:0 0 0 3px color-mix(in srgb,var(--good) 25%,transparent)}
.live.off::before{background:var(--bad)}
.banner{position:sticky;top:8px;z-index:5;text-align:center;margin:8px 0}
.banner a{display:inline-block;padding:6px 14px;border-radius:999px;background:var(--accent);color:#fff;font-size:14px}

/* ---- Compact job rows ---- */
.jobs{background:var(--card);border:1px solid var(--line);border-radius:12px}
.job{border-bottom:1px solid var(--line)}.job:last-child{border-bottom:0}
.job>summary{list-style:none;display:flex;align-items:center;gap:10px;padding:10px 12px;cursor:pointer;user-select:none;position:relative}
.job>summary::-webkit-details-marker{display:none}
.job>summary:hover{background:var(--hover)}
.job:first-child>summary{border-radius:12px 12px 0 0}.job:last-child:not([open])>summary{border-radius:0 0 12px 12px}
.chev{width:16px;height:16px;flex:none;color:var(--muted);transition:transform .15s;transform:rotate(-90deg)}
.job[open] .chev{transform:none}
.src{width:20px;height:20px;flex:none;border-radius:50%;background:var(--up);color:#fff;font:700 10px/20px system-ui;text-align:center;letter-spacing:-.3px}
.ttl{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.job[open] .ttl{white-space:normal;font-weight:600}
.job time{flex:none;font-size:14px;opacity:.85}
.badge{flex:none;min-width:22px;height:22px;padding:0 5px;border:1.5px solid currentColor;border-radius:5px;font:600 12px/19px system-ui;text-align:center}
.badge.good{color:var(--good)}.badge.mid{color:var(--mid)}.badge.bad{color:var(--bad)}.badge.wait{color:var(--muted);border-style:dashed}
.ib{flex:none;width:30px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--line);border-radius:7px;background:var(--card);color:var(--ink);cursor:pointer;padding:0}
.ib:hover{background:var(--hover);text-decoration:none}
.ib svg{width:15px;height:15px}
.menu{position:absolute;right:12px;top:40px;z-index:10;min-width:180px;background:var(--card);border:1px solid var(--line);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.12);padding:4px;display:none;cursor:default}
.menu.show{display:block}
.menu a,.menu button{display:block;width:100%;text-align:left;padding:7px 10px;border:0;background:none;font:inherit;font-size:14px;color:var(--ink);border-radius:5px;cursor:pointer}
.menu a:hover,.menu button:hover{background:var(--hover);text-decoration:none}
.panel{padding:2px 16px 16px 50px;border-top:1px dashed var(--line);background:var(--bg)}
.panel .card{margin:12px 0 0}
.panel .loading{padding:16px 0;color:var(--muted)}
@media(max-width:600px){.panel{padding-left:12px}.job time{display:none}}
.job.fresh>summary{animation:flash 2.5s ease-out}
@keyframes flash{from{background:color-mix(in srgb,var(--accent) 16%,var(--card))}to{background:transparent}}
/* Non-software jobs: light red rows */
.job.nonsw>summary{background:var(--nonsw)}
.job.nonsw>summary:hover{background:var(--nonsw-hover)}
.job.nonsw .src{background:var(--bad)}
.hires{list-style:none;margin:0;padding:0;font-size:14px}.hires li{padding:6px 0;border-bottom:1px solid var(--line)}.hires li:last-child{border-bottom:0}
table.kv.wide td:first-child{width:30%}
.empty{padding:24px;text-align:center;color:var(--muted)}
`;

const ICON_CHEVRON = `<svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>`;
const ICON_EXTERNAL = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2.5h4.5V7"/><path d="M13.5 2.5L7.5 8.5"/><path d="M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>`;
const ICON_MORE = `<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>`;

function layout(title: string, body: string, script = ""): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head><body>
<header><div class="wrap"><h1><a href="/">Software Jobs Radar</a></h1><span class="muted small">Upwork jobs via Vollna, analyzed by Jev &nbsp; <span id="live" class="live" title="Connecting…">Live</span></span></div></header>
<main class="wrap">${body}</main>${script ? `<script>${script}</script>` : ""}</body></html>`;
}

function scoreColor(p: number) {
  return p >= 67 ? "var(--good)" : p >= 34 ? "var(--mid)" : "var(--bad)";
}

function scoreBar(name: string, s: ScoreResult): string {
  return `<div class="score" title="${esc(s.label)} (confidence ${Math.round(s.confidence * 100)}%)">
<div class="lbl"><span>${esc(name)}</span><span>${esc(s.label.split(":")[0])}</span></div>
<div class="bar"><span style="width:${Math.max(3, s.percent)}%;background:${scoreColor(s.percent)}"></span></div></div>`;
}

function analysisChips(row: JobRow, a: JobAnalysis | null): string {
  if (row.status === "pending") return `<span class="chip pending">Analyzing…</span>`;
  if (row.status === "failed") return `<span class="chip warn" title="${esc(row.error)}">Analysis failed</span>`;
  if (!a) return "";
  let s = `<span class="chip cat">${esc(catName(a.category.value))}</span>`;
  if (a.redFlags >= 0.6) s += `<span class="chip warn">Possible red flags</span>`;
  return s;
}

/** 0–10 fit score from Jev: average of client quality, clarity and budget fit. Red flags cap it at 2. */
function fitBadge(row: JobRow, a: JobAnalysis | null): string {
  if (row.status === "pending") return `<span class="badge wait" title="Jev is analyzing this job">…</span>`;
  if (row.status === "failed" || !a) return `<span class="badge bad" title="Analysis failed">!</span>`;
  let fit = Math.round((a.clientQuality.percent + a.clarity.percent + a.budgetFit.percent) / 30);
  if (a.redFlags >= 0.6) fit = Math.min(fit, 2);
  const cls = fit >= 7 ? "good" : fit >= 4 ? "mid" : "bad";
  const tip = `Fit ${fit}/10 · client ${a.clientQuality.percent}, clarity ${a.clarity.percent}, budget ${a.budgetFit.percent}${a.redFlags >= 0.6 ? " · possible red flags" : ""} · ${catName(a.category.value)}`;
  return `<span class="badge ${cls}" title="${esc(tip)}">${fit}</span>`;
}

function clientRowsOf(c: VollnaClientDetails | null): [string, unknown][] {
  if (!c) return [];
  return [
    ["Country", [c.country?.name, c.city].filter(Boolean).join(", ")],
    ["Payment verified", c.payment_method_verified == null ? "" : c.payment_method_verified ? "Yes" : "No"],
    ["Phone verified", c.phone_verified == null ? "" : c.phone_verified ? "Yes" : "No"],
    ["Total spent", c.total_spent != null ? money(c.total_spent) : ""],
    ["Hires", c.total_hires],
    ["Hire rate", c.hire_rate != null ? `${Math.round(c.hire_rate * 100)}%` : ""],
    ["Jobs posted", c.jobs_posted],
    ["Open jobs", c.jobs_open],
    ["Avg hourly paid", c.avg_hourly_rate_paid != null ? `${money(c.avg_hourly_rate_paid)}/hr` : ""],
    ["Hours paid", c.total_hours_paid],
    ["Rating", c.rating != null ? `★ ${Number(c.rating).toFixed(2)} (${c.reviews ?? 0} reviews)` : ""],
    ["Member since", c.registered_at ? c.registered_at.slice(0, 10) : ""],
    ["Industry", c.industry],
    ["Company size", c.company_size],
    ["Client rank", c.rank],
  ];
}

const kvTable = (rows: [string, unknown][]) =>
  rows
    .filter(([, v]) => v !== "" && v != null)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`)
    .join("");

/** Full job details: description, skills, analysis, client, hires. Used in the expanded row and on /jobs/:id. */
export function renderJobDetail(r: JobRow, opts: { showTitle?: boolean } = {}): string {
  const a = parse<JobAnalysis>(r.analysis);
  const skills = parse<string[]>(r.skills) ?? [];
  const c = parse<VollnaClientDetails>(r.client);
  const raw = parse<VollnaProject>(r.raw);
  const questions = raw?.questions ?? [];

  const history = (raw?.client_work_history ?? []).slice(0, 10);
  const historyHtml = history.length
    ? `<div class="card"><h3>Client's recent hires</h3><ul class="hires">${history
        .map((h) => {
          const bits = [
            h.job_info?.type === "HOURLY" && h.rate?.amount != null
              ? `$${h.rate.amount}/hr`
              : h.job_info?.type === "FIXED"
                ? "Fixed price"
                : null,
            h.total_charge != null ? `${money(h.total_charge)} paid` : null,
            h.feedback_to_client?.score != null ? `★ ${h.feedback_to_client.score} from freelancer` : null,
            h.end_date == null ? "In progress" : null,
          ].filter(Boolean);
          return `<li><div>${esc(h.job_info?.title ?? "Untitled")}</div><div class="muted small">${esc(bits.join(" · ") || "—")}</div></li>`;
        })
        .join("")}</ul></div>`
    : "";

  const jobTable = kvTable([
    ["Budget", r.budget || r.budget_type],
    ["Experience", r.experience],
    ["Duration", r.duration],
    ["Posted", r.published ? `${r.published.slice(0, 16).replace("T", " ")} (${ago(r.published)})` : ""],
    ["Connects", raw?.connects_price],
    ["Vollna filter", r.filter_name],
  ]);
  const clientTable = kvTable(clientRowsOf(c));

  const analysis = a
    ? `<div class="card"><h3>Jev analysis</h3>
<div class="chips">${analysisChips(r, a)}<span class="chip">Software: ${Math.round(a.isSoftware * 100)}%</span><span class="chip">Red flags: ${Math.round(a.redFlags * 100)}%</span></div>
<div class="scores">${scoreBar("Client quality", a.clientQuality)}${scoreBar("Clarity", a.clarity)}${scoreBar("Budget fit", a.budgetFit)}${scoreBar("Project size", a.complexity)}</div>
<table class="kv wide" style="margin-top:10px">
<tr><td>Category</td><td>${esc(a.category.label)} <span class="muted small">(${Math.round(a.category.confidence * 100)}% conf.)</span></td></tr>
<tr><td>Project size</td><td>${esc(a.complexity.label)}</td></tr>
</table><p class="muted small" style="margin:8px 0 0">Model ${esc(a.model)} · analyzed ${esc(ago(r.analyzed_at))}</p></div>`
    : `<div class="card">${analysisChips(r, null)}</div>`;

  return `<div class="grid2"><div>
<article class="card">${opts.showTitle ? `<h2>${esc(r.title)}</h2>` : ""}
<h3>Skills</h3><div class="chips">${skills.length ? skills.map((s) => `<span class="chip">${esc(s)}</span>`).join("") : `<span class="muted small">None listed</span>`}</div>
<h3 style="margin-top:14px">Description</h3><div class="desc">${esc(r.description)}</div>
${questions.length ? `<h3 style="margin-top:16px">Screening questions</h3><ol>${questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ol>` : ""}
<p style="margin:16px 0 0"><a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">View job on Upwork ↗</a></p></article>
${analysis}
</div><aside>
<div class="card"><h3>Job</h3><table class="kv">${jobTable}</table></div>
${clientTable ? `<div class="card"><h3>Client</h3><table class="kv">${clientTable}</table></div>` : ""}
${historyHtml}
</aside></div>`;
}

function renderRow(r: JobRow, q?: string): string {
  const a = parse<JobAnalysis>(r.analysis);
  const when = r.published ?? r.received_at;
  const ts = toMs(when);
  const nonSoftware = r.status === "analyzed" && r.is_software != null && r.is_software < config.softwareThreshold;
  return `<details class="job${nonSoftware ? " nonsw" : ""}" data-id="${r.id}">
<summary>${ICON_CHEVRON}<span class="src" title="${esc(r.filter_name ?? "Upwork")}">up</span>
<span class="ttl">${highlight(r.title, q)}</span>
<time ${Number.isNaN(ts) ? "" : `data-ts="${ts}"`} title="${esc(when)}">${esc(ago(when))}</time>
${fitBadge(r, a)}
<a class="ib" href="${esc(r.url)}" target="_blank" rel="noopener" title="Open on Upwork" data-stop>${ICON_EXTERNAL}</a>
<button type="button" class="ib" title="More" data-more>${ICON_MORE}</button>
<div class="menu" data-menu>
<a href="/jobs/${r.id}" target="_blank" data-stop>Open details page</a>
<button type="button" data-copy="${esc(r.url)}">Copy Upwork link</button>
<button type="button" data-hide="${r.id}">Hide this job</button>
</div>
</summary>
<div class="panel"></div>
</details>`;
}

type ListFilters = { q?: string; category?: string; all?: boolean; minClient?: number; page: number; pageSize: number };

export function renderList(rows: JobRow[], total: number, f: ListFilters): string {
  const options = Object.keys(CATEGORIES)
    .map((k) => `<option value="${k}"${f.category === k ? " selected" : ""}>${esc(catName(k))}</option>`)
    .join("");
  const filters = `<form class="filters" method="get" action="/">
<input type="search" name="q" placeholder="Search title, description, skills…" value="${esc(f.q)}">
<select name="category"><option value="">All categories</option>${options}</select>
<select name="minClient"><option value="">Any client</option>
${[34, 67].map((v) => `<option value="${v}"${f.minClient === v ? " selected" : ""}>${v === 34 ? "Decent+ client" : "Strong client"}</option>`).join("")}</select>
<label><input type="checkbox" name="all" value="1"${f.all ? " checked" : ""}> include non-software</label>
<button type="submit">Filter</button></form>`;

  return layout(
    "Software Jobs Radar",
    `${filters}<div id="banner" class="banner" hidden></div><div id="jobs">${renderListBody(rows, total, f)}</div>`,
    LIST_SCRIPT,
  );
}

/** Rows + pager only; also served at /fragments/list for live refresh. */
export function renderListBody(rows: JobRow[], total: number, f: ListFilters): string {
  const list = rows.length
    ? `<div class="jobs">${rows.map((r) => renderRow(r, f.q)).join("")}</div>`
    : `<div class="jobs"><div class="empty">No jobs yet. Waiting for Vollna to send some.</div></div>`;

  const qs = (page: number) => {
    const p = new URLSearchParams();
    if (f.q) p.set("q", f.q);
    if (f.category) p.set("category", f.category);
    if (f.minClient) p.set("minClient", String(f.minClient));
    if (f.all) p.set("all", "1");
    p.set("page", String(page));
    return `/?${p}`;
  };
  const pages = Math.max(1, Math.ceil(total / f.pageSize));
  const pager = `<div class="pager"><span>${f.page > 1 ? `<a href="${qs(f.page - 1)}">← Newer</a>` : ""}</span>
<span class="muted small">Page ${f.page} of ${pages} · ${total} jobs</span>
<span>${f.page < pages ? `<a href="${qs(f.page + 1)}">Older →</a>` : ""}</span></div>`;

  return list + pager;
}

// List page: expandable rows (details loaded on demand), row menu, relative
// times, hidden jobs, and live refresh from /events that keeps open rows open.
const LIST_SCRIPT = `(() => {
  const box = document.getElementById("jobs"), dot = document.getElementById("live"), banner = document.getElementById("banner");
  const params = new URLSearchParams(location.search);
  const page = Number(params.get("page") || 1);
  const baseTitle = document.title;
  const fresh = new Set();
  const hidden = new Set(JSON.parse(localStorage.getItem("hiddenJobs") || "[]"));
  let unseen = 0, timer = null, dropped = false;

  function ago(ms) {
    const m = Math.floor((Date.now() - ms) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return m + (m === 1 ? " minute ago" : " minutes ago");
    const h = Math.floor(m / 60);
    if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
    const d = Math.floor(h / 24);
    return d + (d === 1 ? " day ago" : " days ago");
  }
  function tickTimes() { box.querySelectorAll("time[data-ts]").forEach((t) => { t.textContent = ago(Number(t.dataset.ts)); }); }
  setInterval(tickTimes, 30000);

  async function loadPanel(row, force) {
    const panel = row.querySelector(".panel");
    if (panel.dataset.loaded && !force) return;
    if (!panel.dataset.loaded) panel.innerHTML = '<div class="loading">Loading…</div>';
    try {
      const r = await fetch("/fragments/job/" + row.dataset.id, { cache: "no-store" });
      panel.innerHTML = r.ok ? await r.text() : '<div class="loading">Could not load this job.</div>';
      panel.dataset.loaded = "1";
    } catch { panel.innerHTML = '<div class="loading">Could not load this job.</div>'; }
  }
  function applyHidden() { hidden.forEach((id) => box.querySelector('.job[data-id="' + id + '"]')?.remove()); }
  function closeMenus(except) { box.querySelectorAll(".menu.show").forEach((m) => { if (m !== except) m.classList.remove("show"); }); }

  box.addEventListener("toggle", (e) => { if (e.target.matches?.(".job") && e.target.open) loadPanel(e.target); }, true);
  box.addEventListener("click", (e) => {
    const t = e.target.closest("[data-more],[data-copy],[data-hide],[data-stop],[data-menu]");
    if (!t) { closeMenus(); return; }
    if (t.hasAttribute("data-stop")) { e.stopPropagation(); closeMenus(); return; } // open the link, don't toggle the row
    e.preventDefault(); e.stopPropagation();
    if (t.hasAttribute("data-more")) {
      const menu = t.parentElement.querySelector("[data-menu]");
      closeMenus(menu); menu.classList.toggle("show");
    } else if (t.hasAttribute("data-copy")) {
      navigator.clipboard?.writeText(t.dataset.copy); t.textContent = "Copied!"; setTimeout(closeMenus, 600);
    } else if (t.hasAttribute("data-hide")) {
      hidden.add(t.dataset.hide); localStorage.setItem("hiddenJobs", JSON.stringify([...hidden])); applyHidden();
    }
  });
  document.addEventListener("click", (e) => { if (!box.contains(e.target)) closeMenus(); });

  function setLive(on) { dot.className = "live " + (on ? "on" : "off"); dot.title = on ? "Live: new jobs appear automatically" : "Reconnecting…"; }
  async function refresh() {
    try {
      const r = await fetch("/fragments/list" + location.search, { cache: "no-store" });
      if (!r.ok) return;
      const open = [...box.querySelectorAll(".job[open]")].map((d) => [d.dataset.id, d.querySelector(".panel").innerHTML]);
      box.innerHTML = await r.text();
      applyHidden();
      for (const [id, html] of open) {
        const row = box.querySelector('.job[data-id="' + id + '"]');
        if (!row) continue;
        const panel = row.querySelector(".panel");
        panel.innerHTML = html; panel.dataset.loaded = "1";
        row.open = true;
        loadPanel(row, true); // pick up new analysis results
      }
      fresh.forEach((id) => box.querySelector('.job[data-id="' + id + '"]')?.classList.add("fresh"));
    } catch {}
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(refresh, 400); }
  function newJobsBanner() {
    params.delete("page");
    banner.innerHTML = '<a href="/?' + params + '">New jobs arrived. Show newest</a>';
    banner.hidden = false;
  }

  applyHidden();
  const es = new EventSource("/events");
  es.onopen = () => { setLive(true); if (dropped && page === 1) schedule(); dropped = false; };
  es.onerror = () => { setLive(false); dropped = true; };
  es.addEventListener("job", (ev) => {
    const e = JSON.parse(ev.data);
    if (e.type === "new") {
      fresh.add(String(e.id));
      setTimeout(() => fresh.delete(String(e.id)), 60000);
      if (document.hidden) document.title = "(" + ++unseen + ") " + baseTitle;
    }
    if (page > 1) { if (e.type === "new") newJobsBanner(); } else schedule();
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { unseen = 0; document.title = baseTitle; } });
})();`;

// Job page: reload once this job's analysis finishes.
const jobScript = (id: number, pending: boolean) => `(() => {
  const dot = document.getElementById("live");
  const es = new EventSource("/events");
  es.onopen = () => { dot.className = "live on"; dot.title = "Live"; };
  es.onerror = () => { dot.className = "live off"; dot.title = "Reconnecting…"; };
  es.addEventListener("job", (ev) => {
    const e = JSON.parse(ev.data);
    if (${pending} && e.id === ${id} && e.type !== "new") location.reload();
  });
})();`;

export function renderJob(r: JobRow): string {
  return layout(
    r.title,
    `<p><a href="/">← All jobs</a></p>${renderJobDetail(r, { showTitle: true })}`,
    jobScript(r.id, r.status === "pending"),
  );
}
