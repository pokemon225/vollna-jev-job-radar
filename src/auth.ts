// Accounts and sign-in sessions for the jobs board.
// Passwords are stored as scrypt hashes with a random salt. A session is a random token in an
// HttpOnly cookie; only its SHA-256 hash is stored, so a copy of the database can't be used to sign in.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { db } from "./db.js";

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
`);

// One session per account: while an account is signed in somewhere, signing in anywhere else is refused.
// A version from 23 Dec 2026 replaced the old session instead and kept ended ones in an ended_reason column.
const sessionCols = (db.prepare("PRAGMA table_info(sessions)").all() as unknown as { name: string }[]).map((c) => c.name);
if (sessionCols.includes("ended_reason")) {
  db.exec("DELETE FROM sessions WHERE ended_reason IS NOT NULL");
  db.exec("ALTER TABLE sessions DROP COLUMN ended_reason");
}
// Accounts that have several sessions from before this rule keep only their first.
db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString());
db.exec("DELETE FROM sessions WHERE rowid NOT IN (SELECT MIN(rowid) FROM sessions GROUP BY user_id)");

export const SESSION_DAYS = 30;
export const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;
export const MIN_PASSWORD = 8;

export interface User {
  id: number;
  username: string;
}

// ---------- passwords ----------

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, n, r, p, saltB64, keyB64] = stored.split("$");
  if (alg !== "scrypt" || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  const key = scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return timingSafeEqual(key, expected);
}

// A fixed hash to check against when the username doesn't exist, so both cases take the same time.
const DUMMY_HASH = hashPassword(randomBytes(12).toString("base64"));

// ---------- users ----------

export function countUsers(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM users").get() as unknown as { n: number }).n;
}

export function listUsers(): { username: string; created_at: string; last_login_at: string | null; signed_in_since: string | null }[] {
  return db
    .prepare(
      `SELECT username, created_at, last_login_at,
              (SELECT MIN(s.created_at) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS signed_in_since
       FROM users u ORDER BY username`,
    )
    .all(new Date().toISOString()) as unknown as {
    username: string;
    created_at: string;
    last_login_at: string | null;
    signed_in_since: string | null;
  }[];
}

export function userExists(username: string): boolean {
  return !!db.prepare("SELECT 1 FROM users WHERE username=?").get(username);
}

export function createUser(username: string, password: string): void {
  if (!USERNAME_RE.test(username)) throw new Error("Username must be 3–32 characters: letters, digits, dot, dash or underscore.");
  if (password.length < MIN_PASSWORD) throw new Error(`Password must be at least ${MIN_PASSWORD} characters.`);
  if (db.prepare("SELECT 1 FROM users WHERE username=?").get(username)) throw new Error(`User "${username}" already exists.`);
  db.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)").run(username, hashPassword(password));
}

/** Changes the password and signs the user out everywhere. Returns false if there is no such user. */
export function setPassword(username: string, password: string): boolean {
  if (password.length < MIN_PASSWORD) throw new Error(`Password must be at least ${MIN_PASSWORD} characters.`);
  const u = db.prepare("SELECT id FROM users WHERE username=?").get(username) as unknown as { id: number } | undefined;
  if (!u) return false;
  db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(hashPassword(password), u.id);
  db.prepare("DELETE FROM sessions WHERE user_id=?").run(u.id);
  return true;
}

export function deleteUser(username: string): boolean {
  const u = db.prepare("SELECT id FROM users WHERE username=?").get(username) as unknown as { id: number } | undefined;
  if (!u) return false;
  db.prepare("DELETE FROM sessions WHERE user_id=?").run(u.id);
  db.prepare("DELETE FROM users WHERE id=?").run(u.id);
  return true;
}

/** Checks a username and password; returns the user or null. */
export function checkLogin(username: string, password: string): User | null {
  const u = db.prepare("SELECT id, username, password_hash FROM users WHERE username=?").get(username) as unknown as
    | (User & { password_hash: string })
    | undefined;
  const ok = verifyPassword(password, u?.password_hash ?? DUMMY_HASH);
  return u && ok ? { id: u.id, username: u.username } : null;
}

// ---------- sessions ----------

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The account is signed in somewhere (one session per account, so a new sign-in must wait). */
export function hasActiveSession(userId: number): boolean {
  return !!db.prepare("SELECT 1 FROM sessions WHERE user_id = ? AND expires_at > ?").get(userId, new Date().toISOString());
}

/** Ends the account's session wherever it is. Returns how many were ended, or null if there's no such user. */
export function endSessions(username: string): number | null {
  const u = db.prepare("SELECT id FROM users WHERE username=?").get(username) as unknown as { id: number } | undefined;
  if (!u) return null;
  return Number(db.prepare("DELETE FROM sessions WHERE user_id=? AND expires_at > ?").run(u.id, new Date().toISOString()).changes);
}

export function createSession(userId: number): string {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString());
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(tokenHash(token), userId, expires);
  db.prepare("UPDATE users SET last_login_at=datetime('now') WHERE id=?").run(userId);
  return token;
}

export function sessionUser(token: string | undefined): User | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(tokenHash(token), new Date().toISOString()) as unknown as User | undefined;
  return row ?? null;
}

export function deleteSession(token: string | undefined): void {
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash=?").run(tokenHash(token));
}

// ---------- brute-force protection ----------
// After 5 failed attempts within 15 minutes, that IP and that username are locked for 15 minutes.

const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60_000;
const fails = new Map<string, { count: number; first: number; lockedUntil: number }>();

function keys(ip: string, username: string) {
  return [`ip:${ip}`, `user:${username.toLowerCase()}`];
}

/** Minutes until the next attempt is allowed, or 0 if it's allowed now. */
export function lockedFor(ip: string, username: string): number {
  const now = Date.now();
  let ms = 0;
  for (const k of keys(ip, username)) {
    const f = fails.get(k);
    if (f && f.lockedUntil > now) ms = Math.max(ms, f.lockedUntil - now);
  }
  return Math.ceil(ms / 60_000);
}

export function recordFailure(ip: string, username: string): void {
  const now = Date.now();
  for (const k of keys(ip, username)) {
    let f = fails.get(k);
    if (!f || now - f.first > WINDOW_MS) f = { count: 0, first: now, lockedUntil: 0 };
    f.count++;
    if (f.count >= MAX_FAILS) f.lockedUntil = now + WINDOW_MS;
    fails.set(k, f);
  }
  if (fails.size > 10_000) for (const [k, f] of fails) if (now - f.first > WINDOW_MS && f.lockedUntil < now) fails.delete(k);
}

export function clearFailures(ip: string, username: string): void {
  for (const k of keys(ip, username)) fails.delete(k);
}
