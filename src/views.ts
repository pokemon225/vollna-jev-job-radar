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
  crm: "CRM",
  cms_ecommerce: "CMS / E-commerce",
  blockchain: "Blockchain",
  desktop_embedded: "Desktop / Embedded",
  qa_testing: "QA / Testing",
  other_software: "Other software",
  not_software: "Not software",
};

export const catName = (c: string | null | undefined) => (c ? (CATEGORY_NAMES[c] ?? c) : "");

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
:root{--bg:#f6f7f9;--card:#fff;--ink:#1a1d23;--muted:#667085;--line:#eaecf0;--hover:#f9fafb;--accent:#2f6fed;--good:#12b76a;--mid:#f79009;--bad:#f04438;--mark:#fdf0b5;--up:#14a800;--nonsw:#fff1f0;--nonsw-hover:#ffe4e1;--pg-hover:rgba(0,0,0,.04);--pg-press:rgba(0,0,0,.12);--pg-focus:rgba(0,0,0,.12);--pg-on-accent:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#e6e8ec;--muted:#98a2b3;--line:#262b35;--hover:#1d212a;--accent:#6b9bff;--mark:#5c4d12;--nonsw:#3a1d1f;--nonsw-hover:#47232a;--pg-hover:rgba(255,255,255,.08);--pg-press:rgba(255,255,255,.16);--pg-focus:rgba(255,255,255,.16);--pg-on-accent:rgba(0,0,0,.87)}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink)}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
mark{background:var(--mark);color:inherit;border-radius:3px;padding:0 2px}
header{background:var(--card);border-bottom:1px solid var(--line)}
.wrap{max-width:1100px;margin:0 auto;padding:16px 20px}
header .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px}
header h1{font-size:18px;margin:0}header h1 a{color:var(--ink)}
.hdr-r{display:flex;align-items:center;gap:16px;flex-wrap:wrap;justify-content:flex-end}
.acct{display:inline-flex;align-items:center;gap:10px;padding-left:16px;border-left:1px solid var(--line);font-size:13px}
.acct-name{display:inline-flex;align-items:center;gap:5px;font-weight:600}.acct-name svg{width:14px;height:14px;color:var(--muted)}
.acct form{margin:0}
@media(max-width:700px){.hdr-sub{display:none}.acct{border-left:0;padding-left:0}}
.brand{display:inline-flex;align-items:center;gap:10px;text-decoration:none!important}.logo{display:block;width:30px;height:30px;flex:none}.logo svg{display:block;width:100%;height:100%}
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
.pager{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin:16px 0 40px}
/* Pagination styled like MUI <Pagination color="primary" /> (text variant, circular) */
.pgs{display:flex;align-items:center;flex-wrap:wrap}
.pg{box-sizing:border-box;min-width:32px;height:32px;margin:0 3px;padding:0 6px;border-radius:16px;display:inline-flex;align-items:center;justify-content:center;
  font-family:Roboto,"Helvetica Neue",system-ui,-apple-system,"Segoe UI",Arial,sans-serif;font-size:.875rem;font-weight:400;line-height:1.43;letter-spacing:.01071em;
  color:var(--ink);background:transparent;border:0;user-select:none;-webkit-tap-highlight-color:transparent;
  transition:background-color 250ms cubic-bezier(.4,0,.2,1),color 250ms cubic-bezier(.4,0,.2,1)}
a.pg:hover{background:var(--pg-hover);text-decoration:none}
a.pg:active{background:var(--pg-press)}
a.pg:focus-visible{outline:none;background:var(--pg-focus)}
.pg.cur{background:var(--accent);color:var(--pg-on-accent)}
.pg.off{opacity:.38;pointer-events:none}
.pg.gap{height:auto;padding:0 6px;border-radius:0;cursor:default}
.pg svg{width:1.25rem;height:1.25rem;margin:0 -8px;fill:currentColor}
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
.ent{flex:none;padding:1px 7px;border-radius:999px;background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent);font-size:12px;font-weight:600;white-space:nowrap}
@media(max-width:700px){.ent{display:none}}
.flag{flex:none;width:16px;height:12px;border-radius:2px;box-shadow:0 0 0 1px rgba(0,0,0,.12);object-fit:cover}.flag.none{box-shadow:none}
.bud{flex:none;width:130px;text-align:right;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btn.ghost{background:var(--card);color:var(--ink);border:1px solid var(--line);font:inherit;cursor:pointer}
.btn.ghost:hover{background:var(--hover);opacity:1}
@media(max-width:700px){.bud{width:auto}}
.job[open] .ttl{white-space:normal;font-weight:600}
.job time{flex:none;font-size:14px;opacity:.85}
.badge{flex:none;min-width:22px;height:22px;padding:0 5px;border:1.5px solid currentColor;border-radius:5px;font:600 12px/19px system-ui;text-align:center}
.badge.good{color:var(--good)}.badge.mid{color:var(--mid)}.badge.bad{color:var(--bad)}.badge.wait{color:var(--muted);border-style:dashed}
.badge.none{width:22px;padding:0;color:var(--mid);background:color-mix(in srgb,var(--mid) 30%,transparent)}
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
/* Key info strip: budget, duration, total spent, hires, hire rate */
.keyinfo{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));background:var(--card);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:12px;margin:12px 0 0;overflow:hidden}
.ki{padding:12px 16px;border-right:1px solid var(--line);min-width:0}.ki:last-child{border-right:0}
.ki-l{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
.ki-v{font-size:19px;font-weight:700;line-height:1.3;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ki-v.ki-none{color:var(--muted);font-weight:500;font-size:15px;line-height:1.66}
.ki-s{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media(max-width:760px){.keyinfo{grid-template-columns:repeat(2,minmax(0,1fr))}.ki{border-bottom:1px solid var(--line)}}
.page-title{font-size:20px;margin:4px 0 0}
/* Read / unread */
.dot{width:8px;height:8px;flex:none;border-radius:50%;background:var(--accent);margin:0 -2px 0 -4px}
.job.read .dot{background:transparent}
.job:not(.read) .ttl{font-weight:600}
.job.read:not([open]) .ttl{color:var(--muted)}
.listbar{display:flex;justify-content:space-between;align-items:center;margin:0 4px 6px}
.linkbtn{border:0;background:none;padding:2px 0;font:inherit;font-size:13px;color:var(--accent);cursor:pointer}
.linkbtn:hover{text-decoration:underline}
.hires{list-style:none;margin:0;padding:0;font-size:14px}.hires li{padding:6px 0;border-bottom:1px solid var(--line)}.hires li:last-child{border-bottom:0}
table.kv.wide td:first-child{width:30%}
.empty{padding:24px;text-align:center;color:var(--muted)}
`;

const ICON_CHEVRON = `<svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>`;
const ICON_EXTERNAL = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2.5h4.5V7"/><path d="M13.5 2.5L7.5 8.5"/><path d="M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>`;
// Material "NavigateBefore" / "NavigateNext" icons, as used by MUI Pagination.
const ICON_PREV = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>`;
const ICON_NEXT = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>`;
const ICON_COPY = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></svg>`;
const ICON_MORE = `<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>`;

/** Logo: a radar screen (rings + sweep) with a green blip, on a blue rounded square. Also the favicon. */
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#2f6fed"/><g fill="none" stroke="#fff" stroke-width="1.6" opacity=".55"><circle cx="16" cy="16" r="10.5"/><circle cx="16" cy="16" r="6"/></g><path d="M16 16 L16 5.5 A10.5 10.5 0 0 1 25.1 10.75 Z" fill="#fff" opacity=".35"/><path d="M16 16 L25.1 10.75" stroke="#fff" stroke-width="2" stroke-linecap="round"/><circle cx="16" cy="16" r="1.8" fill="#fff"/><circle cx="20.5" cy="9.5" r="2.3" fill="#3ee07f" stroke="#fff" stroke-width="1"/></svg>`;
const FAVICON = `data:image/svg+xml,${encodeURIComponent(LOGO_SVG)}`;

function layout(title: string, body: string, script = "", user?: string): string {
  const account = user
    ? `<span class="acct"><span class="acct-name" title="Signed in as ${esc(user)}">${ICON_USER}${esc(user)}</span><form method="post" action="/logout"><button type="submit" class="linkbtn">Sign out</button></form></span>`
    : "";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><link rel="icon" type="image/svg+xml" href="${FAVICON}"><style>${CSS}</style></head><body>
<header><div class="wrap"><h1><a href="/" class="brand"><span class="logo" aria-hidden="true">${LOGO_SVG}</span>Software Jobs Radar</a></h1><span class="hdr-r"><span class="muted small hdr-sub">Upwork jobs via Vollna, analyzed by Jev &nbsp; <span id="live" class="live" title="Connecting…">Live</span></span>${account}</span></div></header>
<main class="wrap">${body}</main>${script ? `<script>${script}</script>` : ""}</body></html>`;
}

const ICON_USER = `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="5.2" r="3"/><path d="M2.2 14.2c.6-3 3-4.6 5.8-4.6s5.2 1.6 5.8 4.6z"/></svg>`;

/** Sign-in page. */
export function renderLogin(o: { next: string; username?: string; error?: string; noUsers?: boolean }): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Sign in · Software Jobs Radar</title><link rel="icon" type="image/svg+xml" href="${FAVICON}"><style>${CSS}${LOGIN_CSS}</style></head><body class="login-page">
<main class="login">
<div class="login-brand"><span class="logo" aria-hidden="true">${LOGO_SVG}</span><h1>Software Jobs Radar</h1><p class="muted small">Sign in to see the jobs board</p></div>
<form class="login-card" method="post" action="/login">
${o.error ? `<div class="login-error" role="alert">${esc(o.error)}</div>` : ""}
${o.noUsers ? `<div class="login-note">No accounts yet. On the server, run:<br><code>npm run user -- add yourname</code></div>` : ""}
<input type="hidden" name="next" value="${esc(o.next)}">
<label>Username<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required value="${esc(o.username ?? "")}"${o.username ? "" : " autofocus"}></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required${o.username ? " autofocus" : ""}></label>
<button type="submit">Sign in</button>
</form>
</main></body></html>`;
}

const LOGIN_CSS = `
.login-page{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.login{width:100%;max-width:360px}
.login-brand{text-align:center;margin-bottom:20px}
.login-brand .logo{width:52px;height:52px;margin:0 auto 12px}
.login-brand h1{font-size:22px;margin:0 0 4px}
.login-brand p{margin:0}
.login-card{display:flex;flex-direction:column;gap:14px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:24px;box-shadow:0 1px 3px rgba(0,0,0,.06)}
.login-card label{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:600;color:var(--muted)}
.login-card input{font:inherit;font-weight:400;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink)}
.login-card input:focus{outline:2px solid color-mix(in srgb,var(--accent) 45%,transparent);border-color:var(--accent)}
.login-card button{font:inherit;font-weight:600;padding:10px;border:0;border-radius:8px;background:var(--accent);color:#fff;cursor:pointer}
.login-card button:hover{opacity:.92}
.login-error{padding:10px 12px;border-radius:8px;background:color-mix(in srgb,var(--bad) 12%,transparent);color:var(--bad);font-size:14px}
.login-note{padding:10px 12px;border-radius:8px;background:color-mix(in srgb,var(--mid) 14%,transparent);font-size:13px;line-height:1.6}
.login-note code{font-size:12px}
`;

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

/**
 * Client payment score (1–10) from the average amount the client paid per hire
 * (total_spent / total_hires):
 *   $1,000+       → 8–10  (8: $1k–2.5k, 9: $2.5k–5k, 10: $5k+)
 *   $500–$999     → 5–7   (split evenly: 5, 6, 7)
 *   under $500    → 1–4   (1: <$125, 2: <$250, 3: <$375, 4: <$500)
 * New clients (0 hires and 3 or fewer jobs posted) get no score (null).
 * Other clients with no spend or no hires get 1.
 */
export function clientPayScore(
  c: VollnaClientDetails | null,
  enterprise = false,
): { score: number; avg: number; enterprise?: boolean } | null {
  // Upwork Enterprise clients often hide what they paid, so they can't be rated: fixed score 8.
  if (enterprise) return { score: 8, avg: 0, enterprise: true };
  if (!c) return null;
  const spent = Number(c.total_spent ?? 0);
  const hires = Number(c.total_hires ?? 0);
  if (!Number.isFinite(spent) || !Number.isFinite(hires)) return null;
  if (isNewClient(c)) return null;
  if (spent <= 0 || hires <= 0) return { score: 1, avg: 0 };
  const avg = spent / hires;
  let score: number;
  if (avg >= 1000) score = avg >= 5000 ? 10 : avg >= 2500 ? 9 : 8;
  else if (avg >= 500) score = 5 + Math.min(2, Math.floor(((avg - 500) * 3) / 500));
  else score = 1 + Math.min(3, Math.floor(avg / 125));
  return { score, avg };
}

/** Upwork Enterprise client: Vollna's is_upwork_enterprise_client flag, or client rank "enterprise". */
export function isEnterpriseClient(raw: VollnaProject | null, c: VollnaClientDetails | null): boolean {
  return raw?.is_upwork_enterprise_client === true || c?.rank?.toLowerCase() === "enterprise";
}

/** 0 hires and at most 3 jobs posted: too little history to score. */
function isNewClient(c: VollnaClientDetails): boolean {
  return Number(c.total_hires ?? 0) === 0 && Number(c.jobs_posted ?? 0) <= 3;
}

function payBadge(c: VollnaClientDetails | null, enterprise = false): string {
  const s = clientPayScore(c, enterprise);
  if (!s) {
    const tip = c && isNewClient(c)
      ? `New client: 0 hires, ${Number(c.jobs_posted ?? 0)} job${Number(c.jobs_posted ?? 0) === 1 ? "" : "s"} posted. Not scored.`
      : "No client payment data. Not scored.";
    return `<span class="badge none" title="${esc(tip)}"></span>`;
  }
  const cls = s.score >= 8 ? "good" : s.score >= 5 ? "mid" : "bad";
  const tip = s.enterprise
    ? "Enterprise Client: Upwork hides what Enterprise clients paid, so they get a fixed score of 8"
    : s.avg
    ? `Client paid avg ${money(s.avg)} per hire (${money(c!.total_spent)} across ${c!.total_hires} hires)`
    : "Client has no payment history yet";
  return `<span class="badge ${cls}" title="${esc(tip)}">${s.score}</span>`;
}

/** Budget text for the row: "$3,000", "$40–$150/hr", or "" when not disclosed. */
export function formatBudget(r: JobRow, raw: VollnaProject | null): string {
  const b = raw?.budget_raw;
  const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
  const type = (b?.type ?? r.budget_type ?? "").toLowerCase();
  if (type === "no") return "";
  if (b) {
    if (type === "fixed" && b.fixedAmount) return usd(b.fixedAmount);
    if (type === "hourly") {
      const { hourlyMin: lo, hourlyMax: hi } = b;
      if (lo && hi && lo !== hi) return `${usd(lo)}–${usd(hi)}/hr`;
      if (lo || hi) return `${usd((lo || hi)!)}/hr`;
    }
  }
  return r.budget?.trim() ?? "";
}

function clientRowsOf(c: VollnaClientDetails | null): [string, unknown][] {
  if (!c) return [];
  return [
    ["Country", [c.country?.name, c.city].filter(Boolean).join(", ")],
    ["Payment verified", c.payment_method_verified == null ? "" : c.payment_method_verified ? "Yes" : "No"],
    ["Phone verified", c.phone_verified == null ? "" : c.phone_verified ? "Yes" : "No"],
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

/** The five numbers to check first: budget, duration, total spent, hires, hire rate. */
function keyInfo(r: JobRow, raw: VollnaProject | null, c: VollnaClientDetails | null): string {
  const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
  const spent = c?.total_spent != null && c.total_spent !== "" ? Number(c.total_spent) : null;
  const hires = c?.total_hires != null ? Number(c.total_hires) : null;
  const enterprise = isEnterpriseClient(raw, c);
  const pay = clientPayScore(c, enterprise);
  const tile = (label: string, value: string, sub = "", empty = false) =>
    `<div class="ki"><div class="ki-l">${label}</div><div class="ki-v${empty ? " ki-none" : ""}">${esc(value)}</div>${sub ? `<div class="ki-s">${esc(sub)}</div>` : ""}</div>`;
  const budget = formatBudget(r, raw);
  return `<div class="keyinfo">
${tile("Budget", budget || "Not disclosed", r.budget_type && r.budget_type !== "no" ? (r.budget_type === "hourly" ? "Hourly" : "Fixed price") : "", !budget)}
${tile("Duration", r.duration || "—", raw?.engagement ?? "", !r.duration)}
${tile("Total spent", spent != null && Number.isFinite(spent) ? usd(spent) : enterprise ? "Hidden" : "—", enterprise ? "Enterprise Client" : pay?.avg ? `avg ${usd(pay.avg)} per hire` : "", spent == null)}
${tile("Hires", hires != null && Number.isFinite(hires) ? String(hires) : "—", c?.jobs_posted != null ? `${c.jobs_posted} jobs posted` : "", hires == null)}
${tile("Hire rate", c?.hire_rate != null ? `${Math.round(c.hire_rate * 100)}%` : "—", "", c?.hire_rate == null)}
</div>`;
}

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
    ["Experience", r.experience],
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

  return `${opts.showTitle ? `<h2 class="page-title">${esc(r.title)}</h2>` : ""}${keyInfo(r, raw, c)}<div class="grid2"><div>
<article class="card">
<h3>Skills</h3><div class="chips">${skills.length ? skills.map((s) => `<span class="chip">${esc(s)}</span>`).join("") : `<span class="muted small">None listed</span>`}</div>
<h3 style="margin-top:14px">Description</h3><div class="desc">${esc(r.description)}</div>
${questions.length ? `<h3 style="margin-top:16px">Screening questions</h3><ol>${questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ol>` : ""}
<p style="margin:16px 0 0;display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">View job on Upwork ↗</a><button type="button" class="btn ghost" data-copy-desc="${r.id}" title="Copy title, description and screening questions">Copy job</button></p></article>
${analysis}
</div><aside>
<div class="card"><h3>Job</h3><table class="kv">${jobTable}</table></div>
${clientTable ? `<div class="card"><h3>Client</h3><table class="kv">${clientTable}</table></div>` : ""}
${historyHtml}
</aside></div>`;
}

/** Small client-country flag (16x12, sharp on high-DPI screens). Windows can't draw flag emojis, so these are images. */
function flagImg(c: VollnaClientDetails | null): string {
  const iso = c?.country?.iso_code2?.toLowerCase();
  const name = c?.country?.name ?? "";
  if (!iso || !/^[a-z]{2}$/.test(iso)) return `<span class="flag none" title="Country not shown"></span>`;
  const where = [name, c?.city].filter(Boolean).join(", ");
  return `<img class="flag" src="https://flagcdn.com/16x12/${iso}.png" srcset="https://flagcdn.com/32x24/${iso}.png 2x" width="16" height="12" alt="${esc(iso.toUpperCase())}" title="${esc(where || iso.toUpperCase())}" loading="lazy">`;
}

function renderRow(r: JobRow, q?: string): string {
  const client = parse<VollnaClientDetails>(r.client);
  const raw = parse<VollnaProject>(r.raw);
  const budget = formatBudget(r, raw);
  const enterprise = isEnterpriseClient(raw, client);
  const when = r.published ?? r.received_at;
  const ts = toMs(when);
  const nonSoftware = r.status === "analyzed" && r.is_software != null && r.is_software < config.softwareThreshold;
  return `<details class="job${nonSoftware ? " nonsw" : ""}" data-id="${r.id}">
<summary>${ICON_CHEVRON}<span class="dot" title="Unread"></span><span class="src" title="${esc(r.filter_name ?? "Upwork")}">up</span>
<span class="ttl">${highlight(r.title, q)}</span>
<span class="bud" title="${budget ? `Budget (${esc(r.budget_type ?? "")})` : "Budget not disclosed"}">${esc(budget)}</span>
<time ${Number.isNaN(ts) ? "" : `data-ts="${ts}"`} title="${esc(when)}">${esc(ago(when))}</time>
${enterprise ? `<span class="ent" title="Upwork Enterprise client: amount paid is hidden; scored 8">Enterprise Client</span>` : ""}${flagImg(client)}${payBadge(client, enterprise)}
<a class="ib" href="${esc(r.url)}" target="_blank" rel="noopener" title="Open on Upwork" data-stop>${ICON_EXTERNAL}</a>
<button type="button" class="ib" title="Copy title, description and screening questions" data-copy-row="${r.id}">${ICON_COPY}</button>
<button type="button" class="ib" title="More" data-more>${ICON_MORE}</button>
<div class="menu" data-menu>
<a href="/jobs/${r.id}" target="_blank" data-stop>Open details page</a>
<button type="button" data-read-toggle="${r.id}">Mark as read</button>
<button type="button" data-copy-row="${r.id}">Copy title, description &amp; questions</button>
<button type="button" data-copy="${esc(r.url)}">Copy Upwork link</button>
<button type="button" data-hide="${r.id}">Hide this job</button>
</div>
</summary>
<div class="panel"></div>
</details>`;
}

type ListFilters = { q?: string; category?: string; all?: boolean; minClient?: number; page: number; pageSize: number };

export function renderList(rows: JobRow[], total: number, f: ListFilters, user?: string): string {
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
    user,
  );
}

/** Rows + pager only; also served at /fragments/list for live refresh. */
export function renderListBody(rows: JobRow[], total: number, f: ListFilters): string {
  const list = rows.length
    ? `<div class="listbar"><span class="muted small" data-unread-count></span><button type="button" class="linkbtn" data-mark-all>Mark page as read</button></div>
<div class="jobs">${rows.map((r) => renderRow(r, f.q)).join("")}</div>`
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
  const cur = Math.min(f.page, pages);
  const first = total ? (cur - 1) * f.pageSize + 1 : 0;
  const last = Math.min(total, cur * f.pageSize);
  const link = (p: number, label: string, cls = "", aria = "") =>
    `<a class="pg${cls}" href="${qs(p)}"${aria ? ` aria-label="${aria}"` : ""}>${label}</a>`;
  const disabled = (label: string) => `<span class="pg off" aria-disabled="true">${label}</span>`;
  const nums = pageWindow(cur, pages)
    .map((p) =>
      p === "gap"
        ? `<span class="pg gap">…</span>`
        : p === cur
          ? `<span class="pg cur" aria-current="page">${p}</span>`
          : link(p, String(p), "", `Page ${p}`),
    )
    .join("");
  const pager = `<nav class="pager" aria-label="Pagination">
<span class="muted small">${total ? `Showing ${first}–${last} of ${total} jobs` : "0 jobs"}</span>
${pages > 1 ? `<div class="pgs">${cur > 1 ? link(cur - 1, ICON_PREV, " nav", "Go to previous page") : disabled(ICON_PREV)}${nums}${cur < pages ? link(cur + 1, ICON_NEXT, " nav", "Go to next page") : disabled(ICON_NEXT)}</div>` : ""}
</nav>`;

  return list + pager;
}

/** Page numbers to show: always first and last, the current page ±1, and "gap" for skipped runs. */
function pageWindow(cur: number, pages: number): (number | "gap")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const set = new Set([1, pages, cur - 1, cur, cur + 1]);
  if (cur <= 4) [2, 3, 4, 5].forEach((p) => set.add(p)); // near the start: 1 2 3 4 5 … N
  if (cur >= pages - 3) [pages - 4, pages - 3, pages - 2, pages - 1].forEach((p) => set.add(p)); // near the end
  const sorted = [...set].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  const out: (number | "gap")[] = [];
  sorted.forEach((p, i) => {
    if (i && p - sorted[i - 1] > 1) out.push(p - sorted[i - 1] === 2 ? p - 1 : "gap");
    out.push(p);
  });
  return out;
}

// Clipboard helper shared by both pages. navigator.clipboard needs HTTPS or
// localhost; fall back to execCommand for plain-http hosts.
const COPY_JS = `
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand("copy"); } catch {}
    ta.remove(); return ok;
  }
  const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg>';
  const CROSS_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  // After copying: icon buttons swap to a check (or cross on failure), text buttons show "✓ Copied".
  function flash(el, ok) {
    if (!el.dataset.orig) { el.dataset.orig = el.innerHTML; el.dataset.origTitle = el.title; }
    clearTimeout(el._flashTimer);
    const isIcon = !!el.querySelector("svg");
    el.innerHTML = isIcon ? (ok ? CHECK_SVG : CROSS_SVG) : (ok ? "✓ Copied" : "✕ Copy failed");
    el.title = ok ? "Copied!" : "Copy failed";
    el.style.color = ok ? "var(--good)" : "var(--bad)";
    el.style.borderColor = ok ? "var(--good)" : "var(--bad)";
    el._flashTimer = setTimeout(() => {
      el.innerHTML = el.dataset.orig; el.title = el.dataset.origTitle;
      el.style.color = ""; el.style.borderColor = "";
      delete el.dataset.orig; delete el.dataset.origTitle;
    }, 1500);
  }
  // Text copied by every "Copy" button: title, description and screening questions.
  function jobText(j) {
    let s = "Title: " + (j.title || "") + "\\n\\nDescription:\\n" + (j.description || "").trim();
    if (j.questions && j.questions.length)
      s += "\\n\\nScreening questions:\\n" + j.questions.map((q, i) => (i + 1) + ". " + q).join("\\n");
    return s;
  }
  async function copyJob(id) {
    try {
      const r = await fetch("/api/jobs/" + id, { cache: "no-store" });
      if (!r.ok) return false;
      return await copyText(jobText(await r.json()));
    } catch { return false; }
  }
  // "Copy job" button inside the expanded details / job page.
  document.addEventListener("click", async (e) => {
    const b = e.target.closest?.("[data-copy-desc]");
    if (!b) return;
    e.preventDefault();
    flash(b, await copyJob(b.dataset.copyDesc));
  });
`;

// Read status, stored in this browser's localStorage as a JSON array of job ids under "readJobs".
// Shared by the list page and the job page; other open tabs are kept in sync via the "storage" event.
const READ_JS = `
  const READ_KEY = "readJobs", READ_MAX = 10000;
  function loadRead() { try { return new Set(JSON.parse(localStorage.getItem(READ_KEY) || "[]").map(String)); } catch { return new Set(); } }
  let readJobs = loadRead();
  function saveRead() {
    let ids = [...readJobs];
    if (ids.length > READ_MAX) { ids = ids.slice(-READ_MAX); readJobs = new Set(ids); } // keep the most recent
    try { localStorage.setItem(READ_KEY, JSON.stringify(ids)); } catch {}
  }
  function setRead(id, isRead) {
    id = String(id);
    if (isRead) { readJobs.delete(id); readJobs.add(id); } else readJobs.delete(id); // re-add = most recent
    saveRead();
  }
  function onReadChange(fn) {
    window.addEventListener("storage", (e) => { if (e.key === READ_KEY) { readJobs = loadRead(); fn(); } });
  }
`;

// List page: expandable rows (details loaded on demand), row menu, relative
// times, hidden jobs, and live refresh from /events that keeps open rows open.
const LIST_SCRIPT = `(() => {
${COPY_JS}
${READ_JS}
  const box = document.getElementById("jobs"), dot = document.getElementById("live"), banner = document.getElementById("banner");
  const params = new URLSearchParams(location.search);
  const page = Number(params.get("page") || 1);
  const baseTitle = document.title;
  const fresh = new Set(), seen = new Set(), arrived = new Set();
  const toLogin = () => { location.href = "/login?next=" + encodeURIComponent(location.pathname + location.search); };
  const hidden = new Set(JSON.parse(localStorage.getItem("hiddenJobs") || "[]"));
  let unseen = 0, timer = null, dropped = false;

  // Read status (localStorage, see READ_JS): blue dot + bold title until read.
  function applyRead() {
    let unread = 0;
    box.querySelectorAll(".job").forEach((d) => {
      const isRead = readJobs.has(d.dataset.id);
      d.classList.toggle("read", isRead);
      if (!isRead) unread++;
      const marker = d.querySelector(".dot");
      if (marker) marker.title = isRead ? "Read" : "Unread";
      const b = d.querySelector("[data-read-toggle]");
      if (b) b.textContent = isRead ? "Mark as unread" : "Mark as read";
    });
    const c = box.querySelector("[data-unread-count]");
    if (c) c.textContent = unread ? unread + " unread on this page" : "All read on this page";
  }
  onReadChange(applyRead); // another tab marked something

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
      if (r.status === 401) return toLogin();
      panel.innerHTML = r.ok ? await r.text() : '<div class="loading">Could not load this job.</div>';
      panel.dataset.loaded = "1";
    } catch { panel.innerHTML = '<div class="loading">Could not load this job.</div>'; }
  }
  function applyHidden() { hidden.forEach((id) => box.querySelector('.job[data-id="' + id + '"]')?.remove()); }
  function closeMenus(except) { box.querySelectorAll(".menu.show").forEach((m) => { if (m !== except) m.classList.remove("show"); }); }

  box.addEventListener("toggle", (e) => {
    if (!e.target.matches?.(".job") || !e.target.open) return;
    loadPanel(e.target);
    setRead(e.target.dataset.id, true); applyRead(); // opening a job marks it read
  }, true);
  box.addEventListener("click", (e) => {
    if (e.target.closest("[data-copy-desc]")) return; // handled by COPY_JS
    const t = e.target.closest("[data-more],[data-copy],[data-copy-row],[data-hide],[data-read-toggle],[data-mark-all],[data-stop],[data-menu]");
    if (!t) { closeMenus(); return; }
    if (t.hasAttribute("data-stop")) { e.stopPropagation(); closeMenus(); return; } // open the link, don't toggle the row
    e.preventDefault(); e.stopPropagation();
    if (t.hasAttribute("data-more")) {
      const menu = t.parentElement.querySelector("[data-menu]");
      closeMenus(menu); menu.classList.toggle("show");
    } else if (t.hasAttribute("data-copy")) {
      copyText(t.dataset.copy).then((ok) => { flash(t, ok); setTimeout(closeMenus, 700); });
    } else if (t.hasAttribute("data-copy-row")) {
      // The row doesn't hold the job text (details load on demand), so copyJob fetches it.
      copyJob(t.dataset.copyRow).then((ok) => { flash(t, ok); if (t.closest("[data-menu]")) setTimeout(closeMenus, 700); });
    } else if (t.hasAttribute("data-read-toggle")) {
      const id = t.dataset.readToggle;
      setRead(id, !readJobs.has(id)); applyRead(); closeMenus();
    } else if (t.hasAttribute("data-mark-all")) {
      box.querySelectorAll(".job").forEach((d) => readJobs.add(d.dataset.id));
      saveRead(); applyRead();
    } else if (t.hasAttribute("data-hide")) {
      hidden.add(t.dataset.hide); localStorage.setItem("hiddenJobs", JSON.stringify([...hidden])); applyHidden();
    }
  });
  document.addEventListener("click", (e) => { if (!box.contains(e.target)) closeMenus(); });

  function setLive(on) { dot.className = "live " + (on ? "on" : "off"); dot.title = on ? "Live: new jobs appear automatically" : "Reconnecting…"; }
  async function refresh() {
    try {
      const r = await fetch("/fragments/list" + location.search, { cache: "no-store" });
      if (r.status === 401) return toLogin();
      if (!r.ok) return;
      const open = [...box.querySelectorAll(".job[open]")].map((d) => [d.dataset.id, d.querySelector(".panel").innerHTML]);
      box.innerHTML = await r.text();
      applyHidden();
      applyRead();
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
  applyRead();
  const es = new EventSource("/events");
  es.onopen = () => { setLive(true); if (dropped && page === 1) schedule(); dropped = false; };
  // A closed stream (not a retry) usually means the session ended: refresh() then goes to sign-in.
  es.onerror = () => { setLive(false); dropped = true; if (es.readyState === 2) refresh(); };
  // A job counts as new once Jev has classified it: only software jobs, unless
  // "show non-software" is on (then every job). Failed analyses count too, since they stay listed.
  const showAll = params.get("all") === "1";
  es.addEventListener("job", (ev) => {
    const e = JSON.parse(ev.data);
    const id = String(e.id);
    if (e.type === "new") arrived.add(id);
    const counts = e.type === "failed" || (e.type === "analyzed" && (showAll || e.software));
    // Already counted, or listed before it arrived here (a re-analysis): not new.
    const isNew = counts && !seen.has(id) && (arrived.has(id) || !box.querySelector('.job[data-id="' + id + '"]'));
    if (isNew) {
      seen.add(id);
      fresh.add(id);
      setTimeout(() => fresh.delete(id), 60000);
      if (document.hidden) document.title = "(" + ++unseen + ") " + baseTitle;
    }
    if (page > 1) { if (isNew) newJobsBanner(); }
    else if (e.type !== "new" || showAll) schedule(); // software-only: wait for the verdict before showing the row
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { unseen = 0; document.title = baseTitle; } });
})();`;

// Job page: reload once this job's analysis finishes.
const jobScript = (id: number, pending: boolean) => `(() => {
${COPY_JS}
${READ_JS}
  setRead(${id}, true); // viewing the job page marks it read
  const dot = document.getElementById("live");
  const es = new EventSource("/events");
  es.onopen = () => { dot.className = "live on"; dot.title = "Live"; };
  // A closed stream (not a retry) usually means the session ended: reloading leads to sign-in.
  es.onerror = () => { dot.className = "live off"; dot.title = "Reconnecting…"; if (es.readyState === 2) location.reload(); };
  es.addEventListener("job", (ev) => {
    const e = JSON.parse(ev.data);
    if (${pending} && e.id === ${id} && e.type !== "new") location.reload();
  });
})();`;

export function renderJob(r: JobRow, user?: string): string {
  return layout(
    r.title,
    `<p><a href="/">← All jobs</a></p>${renderJobDetail(r, { showTitle: true })}`,
    jobScript(r.id, r.status === "pending"),
    user,
  );
}
