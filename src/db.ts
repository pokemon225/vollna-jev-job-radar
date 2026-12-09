// Built-in SQLite (Node >= 22.5; needs --experimental-sqlite before Node 22.13).
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.js";
import type { VollnaProject } from "./vollna.js";
import { canonicalJobUrl, parseSkills } from "./vollna.js";
import type { JobAnalysis } from "./jev.js";

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);
db.exec("PRAGMA journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS jobs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  url           TEXT NOT NULL UNIQUE,          -- canonical Upwork URL (dedup key)
  tracking_url  TEXT,                          -- Vollna redirect URL as received
  title         TEXT NOT NULL,
  description   TEXT,
  skills        TEXT NOT NULL DEFAULT '[]',   -- JSON array
  budget_type   TEXT,
  budget        TEXT,
  experience    TEXT,
  duration      TEXT,
  client        TEXT,                          -- JSON client_details
  filter_name   TEXT,
  published     TEXT,
  received_at   TEXT NOT NULL DEFAULT (datetime('now')),
  raw           TEXT NOT NULL,                 -- full Vollna project JSON
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | analyzed | failed
  attempts      INTEGER NOT NULL DEFAULT 0,
  error         TEXT,
  analysis      TEXT,                          -- JSON JobAnalysis
  analyzed_at   TEXT,
  is_software   REAL,
  category      TEXT,
  client_score  REAL
);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS jobs_received ON jobs(received_at DESC);
`);

// Added later: when the job was sent to Telegram (so each job is sent once, even after a re-analysis).
if (!(db.prepare("PRAGMA table_info(jobs)").all() as unknown as { name: string }[]).some((c) => c.name === "notified_at")) {
  db.exec("ALTER TABLE jobs ADD COLUMN notified_at TEXT");
}

// Telegram chats subscribed with /start. mode: "all" jobs or only "software" jobs.
db.exec(`
CREATE TABLE IF NOT EXISTS telegram_subscribers (
  chat_id    TEXT PRIMARY KEY,
  name       TEXT,
  mode       TEXT NOT NULL DEFAULT 'all',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

export interface Subscriber {
  chat_id: string;
  name: string | null;
  mode: "all" | "software";
}

/** Adds or updates a subscriber; returns true if the chat was not subscribed before. */
export function subscribe(chatId: string, name: string | null, mode: "all" | "software"): boolean {
  const existed = db.prepare("SELECT 1 FROM telegram_subscribers WHERE chat_id=?").get(chatId);
  db.prepare(
    `INSERT INTO telegram_subscribers (chat_id, name, mode) VALUES (?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET name=excluded.name`,
  ).run(chatId, name, mode);
  return !existed;
}

export function unsubscribe(chatId: string): boolean {
  return db.prepare("DELETE FROM telegram_subscribers WHERE chat_id=?").run(chatId).changes > 0;
}

export function getSubscriber(chatId: string): Subscriber | undefined {
  return db.prepare("SELECT chat_id, name, mode FROM telegram_subscribers WHERE chat_id=?").get(chatId) as unknown as
    | Subscriber
    | undefined;
}

export function listSubscribers(): Subscriber[] {
  return db.prepare("SELECT chat_id, name, mode FROM telegram_subscribers").all() as unknown as Subscriber[];
}

// Server heartbeat and outages, so `npm run sync` knows which time span it missed.
db.exec(`
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS outages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,   -- ISO time of the last heartbeat before the outage
  ended_at   TEXT NOT NULL,   -- ISO time the server started again
  synced_at  TEXT             -- set once npm run sync has fetched the jobs from this span
);
`);

export function getMeta(key: string): string | null {
  return (db.prepare("SELECT value FROM meta WHERE key=?").get(key) as unknown as { value: string } | undefined)?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
}

export interface Outage {
  id: number;
  started_at: string;
  ended_at: string;
}

export function recordOutage(startedAt: string, endedAt: string): void {
  db.prepare("INSERT INTO outages (started_at, ended_at) VALUES (?, ?)").run(startedAt, endedAt);
}

export function unsyncedOutages(): Outage[] {
  return db.prepare("SELECT id, started_at, ended_at FROM outages WHERE synced_at IS NULL ORDER BY started_at").all() as unknown as Outage[];
}

export function markOutagesSynced(ids: number[]): void {
  const stmt = db.prepare("UPDATE outages SET synced_at=? WHERE id=?");
  const now = new Date().toISOString();
  for (const id of ids) stmt.run(now, id);
}

export function hasJobUrl(url: string): boolean {
  return !!db.prepare("SELECT 1 FROM jobs WHERE url=?").get(canonicalJobUrl(url));
}

/** Most recent publish (or receive) time among saved jobs, in ms; null if there are none. */
export function newestJobTime(): number | null {
  const rows = db.prepare("SELECT published, received_at FROM jobs ORDER BY id DESC LIMIT 500").all() as unknown as {
    published: string | null;
    received_at: string;
  }[];
  let best: number | null = null;
  for (const r of rows) {
    const t = Date.parse(r.published ?? r.received_at.replace(" ", "T") + "Z");
    if (Number.isFinite(t) && (best == null || t > best)) best = t;
  }
  return best;
}

export function savedFilterNames(): string[] {
  return (db.prepare("SELECT DISTINCT filter_name FROM jobs WHERE filter_name IS NOT NULL").all() as unknown as { filter_name: string }[]).map(
    (r) => r.filter_name,
  );
}

/** Claims a job for notification; true only the first time it is called for that job. */
export function claimNotification(id: number): boolean {
  return db.prepare("UPDATE jobs SET notified_at=datetime('now') WHERE id=? AND notified_at IS NULL").run(id).changes > 0;
}

export interface JobRow {
  id: number;
  url: string;
  tracking_url: string | null;
  title: string;
  description: string | null;
  skills: string;
  budget_type: string | null;
  budget: string | null;
  experience: string | null;
  duration: string | null;
  client: string | null;
  filter_name: string | null;
  published: string | null;
  received_at: string;
  raw: string;
  status: "pending" | "analyzed" | "failed";
  attempts: number;
  error: string | null;
  analysis: string | null;
  analyzed_at: string | null;
  is_software: number | null;
  category: string | null;
  client_score: number | null;
  notified_at: string | null;
}

const insertStmt = db.prepare(`
  INSERT INTO jobs (url, tracking_url, title, description, skills, budget_type, budget, experience, duration, client, filter_name, published, raw)
  VALUES (@url, @tracking_url, @title, @description, @skills, @budget_type, @budget, @experience, @duration, @client, @filter_name, @published, @raw)
  ON CONFLICT(url) DO NOTHING
`);

/** Inserts a job; returns its id if new, or null if it was already stored. */
export function insertJob(p: VollnaProject, filterName: string | null): number | null {
  const res = insertStmt.run({
    url: canonicalJobUrl(p.url),
    tracking_url: p.url,
    title: p.title,
    description: p.description ?? null,
    skills: JSON.stringify(parseSkills(p.skills)),
    budget_type: p.budget_type ?? null,
    budget: p.budget ?? null,
    experience: p.experience_level ?? null,
    duration: p.duration ?? null,
    client: p.client_details ? JSON.stringify(p.client_details) : null,
    filter_name: filterName,
    published: p.published ?? null,
    raw: JSON.stringify(p),
  });
  return res.changes ? Number(res.lastInsertRowid) : null;
}

export function getJob(id: number): JobRow | undefined {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as unknown as JobRow | undefined;
}

export function pendingJobIds(): number[] {
  return (db.prepare("SELECT id FROM jobs WHERE status = 'pending' ORDER BY id").all() as unknown as { id: number }[]).map(
    (r) => r.id,
  );
}

export function saveAnalysis(id: number, a: JobAnalysis): void {
  db.prepare(
    `UPDATE jobs SET status='analyzed', error=NULL, analysis=?, analyzed_at=datetime('now'),
       is_software=?, category=?, client_score=?, attempts=attempts+1 WHERE id=?`,
  ).run(JSON.stringify(a), a.isSoftware, a.category.value, a.clientQuality.percent, id);
}

export function markFailed(id: number, error: string, final: boolean): void {
  db.prepare(`UPDATE jobs SET status=?, error=?, attempts=attempts+1 WHERE id=?`).run(
    final ? "failed" : "pending",
    error.slice(0, 2000),
    id,
  );
}

export function resetToPending(id: number): void {
  // Fresh retry budget for a manual re-analysis.
  db.prepare(`UPDATE jobs SET status='pending', error=NULL, attempts=0 WHERE id=?`).run(id);
}

export interface ListOptions {
  category?: string;
  q?: string;
  includeNonSoftware?: boolean;
  minClient?: number;
  limit?: number;
  offset?: number;
}

export function listJobs(o: ListOptions): { rows: JobRow[]; total: number } {
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (!o.includeNonSoftware) {
    where.push("(status != 'analyzed' OR is_software >= @thr)");
    params.thr = config.softwareThreshold;
  }
  if (o.category) {
    where.push("category = @category");
    params.category = o.category;
  }
  if (o.minClient != null && !Number.isNaN(o.minClient)) {
    where.push("client_score >= @minClient");
    params.minClient = o.minClient;
  }
  if (o.q) {
    where.push("(title LIKE @q OR description LIKE @q OR skills LIKE @q)");
    params.q = `%${o.q}%`;
  }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM jobs ${w}`).get(params) as unknown as { n: number }).n;
  const rows = db
    .prepare(`SELECT * FROM jobs ${w} ORDER BY COALESCE(published, received_at) DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit: o.limit ?? 30, offset: o.offset ?? 0 }) as unknown as JobRow[];
  return { rows, total };
}
