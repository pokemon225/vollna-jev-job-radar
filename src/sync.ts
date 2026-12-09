// npm run sync — fetch jobs posted while the server was down from the Vollna API and add them.
//
//   npm run sync                      jobs since the last outage (or since the newest saved job)
//   npm run sync -- --since 6h        jobs from the last 6 hours (also 90m, 2d, or an ISO time)
//   npm run sync -- --max 100         at most 100 jobs per filter (each new job costs 1 Vollna credit)
//   npm run sync -- --filter 123      only this Vollna filter id (comma-separate several)
//
// If the server is running, the jobs are posted to its own webhook, so they are analyzed, shown live
// and sent to Telegram like any other job. If it isn't, they are saved as pending and analyzed when
// the server starts.
import { config } from "./config.js";
import { hasJobUrl, insertJob, markOutagesSynced, newestJobTime, savedFilterNames, unsyncedOutages, getMeta } from "./db.js";
import { fetchProjectsSince, listFilters, toWebhookProject, VollnaApiError, type ApiFilter } from "./vollnaApi.js";
import type { VollnaProject } from "./vollna.js";

const OVERLAP_MS = 10 * 60_000; // start a little before the gap, in case of clock differences

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
}

function parseSince(v: string): number {
  const m = v.match(/^(\d+(?:\.\d+)?)\s*(m|min|h|d)$/i);
  if (m) {
    const unit = m[2].toLowerCase();
    return Date.now() - Number(m[1]) * (unit === "d" ? 86_400_000 : unit === "h" ? 3_600_000 : 60_000);
  }
  const t = Date.parse(v);
  if (Number.isFinite(t)) return t;
  throw new Error(`Can't read --since "${v}". Use e.g. 90m, 6h, 2d or 2026-12-09T08:00:00Z.`);
}

const fmt = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";

/** Where to start: --since, else the oldest outage not synced yet, else the newest saved job. */
function startTime(): { since: number; why: string; outageIds: number[] } {
  const given = arg("since");
  const outages = unsyncedOutages();
  if (given) {
    const since = parseSince(given);
    return { since, why: `--since ${given}`, outageIds: outages.filter((o) => Date.parse(o.started_at) >= since).map((o) => o.id) };
  }
  const starts = outages.map((o) => Date.parse(o.started_at));
  // The server may be down right now: its last heartbeat is then the start of the gap.
  const beat = getMeta("heartbeat");
  const beatStale = beat && Date.now() - Date.parse(beat) > 120_000;
  if (beatStale) starts.push(Date.parse(beat!));
  if (starts.length) {
    const from = Math.min(...starts);
    return {
      since: from - OVERLAP_MS,
      why: `${outages.length ? `${outages.length} outage(s) not synced yet` : "server is not running"}, from ${fmt(from)}`,
      outageIds: outages.map((o) => o.id),
    };
  }
  const newest = newestJobTime();
  if (newest != null) return { since: newest - OVERLAP_MS, why: `newest saved job, ${fmt(newest)}`, outageIds: [] };
  return { since: Date.now() - 6 * 3_600_000, why: "no saved jobs: last 6 hours", outageIds: [] };
}

async function pickFilters(): Promise<ApiFilter[]> {
  const wanted = (arg("filter") ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => n > 0);
  const ids = wanted.length ? wanted : config.vollna.filterIds;
  const all = await listFilters();
  if (ids.length) return ids.map((id) => all.find((f) => f.id === id) ?? { id, name: `filter ${id}` });
  // Default: the filters that feed this board (their names appear on saved jobs).
  const names = new Set(savedFilterNames());
  const matched = all.filter((f) => names.has(f.name));
  if (matched.length) return matched;
  console.log("No Vollna filter matches the saved jobs' filter names, so all filters are synced.");
  return all;
}

/** Posts to this server's webhook; returns false if the server isn't reachable. */
async function postToServer(filter: ApiFilter, projects: VollnaProject[]): Promise<boolean> {
  const url = `http://127.0.0.1:${config.port}/webhook/vollna`;
  for (let i = 0; i < projects.length; i += 50) {
    const chunk = projects.slice(i, i + 50);
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${config.webhookToken}` },
        body: JSON.stringify({ total: chunk.length, filter: { id: filter.id, name: filter.name }, projects: chunk }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      if (i === 0) return false; // not running
      throw new Error("the server stopped responding during the sync");
    }
    if (!res.ok) throw new Error(`the server's webhook answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return true;
}

async function main(): Promise<void> {
  if (!config.vollna.apiToken) {
    console.error(
      [
        "VOLLNA_API_TOKEN is not set.",
        "1. In Vollna, open the profile menu → API Tokens and create a token.",
        "   (API access comes with the Agency plan, or as an add-on on other plans.)",
        "2. Add it to .env:  VOLLNA_API_TOKEN=...",
        "3. Run npm run sync again.",
      ].join("\n"),
    );
    process.exit(1);
  }
  const max = Math.max(10, Number(arg("max") ?? 300));
  const { since, why, outageIds } = startTime();
  console.log(`Fetching jobs published since ${fmt(since)} (${why}), at most ${max} per filter.`);

  const filters = await pickFilters();
  if (!filters.length) {
    console.log("No Vollna filters found.");
    return;
  }

  let totalNew = 0;
  let complete = true;
  let serverUp: boolean | null = null;
  for (const f of filters) {
    const r = await fetchProjectsSince(f.id, Math.floor(since / 1000), max);
    const mapped = r.projects.map(toWebhookProject).filter((p): p is VollnaProject => p != null);
    const fresh = mapped.filter((p) => !hasJobUrl(p.url));
    let how = "";
    if (fresh.length) {
      if (serverUp !== false) serverUp = await postToServer(f, fresh);
      if (serverUp) how = "sent to the running server (analysis and Telegram follow)";
      else {
        for (const p of fresh) insertJob(p, f.name);
        how = "saved as pending (the server isn't running; they're analyzed when it starts)";
      }
    }
    totalNew += fresh.length;
    if (r.stoppedBy === "max-jobs") complete = false;
    const credits = r.creditsRemaining == null || r.creditsRemaining < 0 ? "" : `, ${r.creditsRemaining} left`;
    console.log(
      `• ${f.name} (#${f.id}): ${r.projects.length} job(s) since then, ${fresh.length} new, ${mapped.length - fresh.length} already saved` +
        ` · ${r.pages} request(s), ${r.creditsUsed} credit(s) used${credits}` +
        (r.stoppedBy === "max-jobs" ? ` · stopped at --max ${max}; older jobs not fetched` : "") +
        (how ? `\n  → ${how}` : ""),
    );
  }
  if (complete) markOutagesSynced(outageIds);
  else console.log("Some filters hit --max, so the outage stays marked as not synced. Run again with a higher --max.");
  console.log(totalNew ? `Done: ${totalNew} missed job(s) added.` : "Done: the database was already up to date.");
}

main().catch((e) => {
  console.error(e instanceof VollnaApiError ? e.message : `Sync failed: ${(e as Error).message}`);
  process.exit(1);
});
