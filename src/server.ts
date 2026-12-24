import Fastify from "fastify";
import { timingSafeEqual } from "node:crypto";
import { config } from "./config.js";
import { getJob, insertJob, listJobs, resetToPending, type JobRow } from "./db.js";
import { enqueue, queueSize } from "./queue.js";
import { renderJob, renderJobDetail, renderList, renderListBody, renderLogin } from "./views.js";
import {
  checkLogin,
  clearFailures,
  countUsers,
  createSession,
  deleteSession,
  hasActiveSession,
  lockedFor,
  recordFailure,
  sessionUser,
  SESSION_DAYS,
  type User,
} from "./auth.js";
import { emitJobEvent, onJobEvent } from "./events.js";
import { isValidProject, type VollnaWebhookPayload } from "./vollna.js";

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
}

const COOKIE = "radar_sid";

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** Only same-site paths, so the login page can't be used to redirect people elsewhere. */
function safeNext(next: unknown): string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

// Reachable without signing in: the login page, Vollna's webhook (has its own token) and the health check.
const PUBLIC_PATHS = new Set(["/login", "/webhook/vollna", "/health"]);

// With BOARD_LOCAL_ONLY, the only paths other machines can reach.
const REMOTE_PATHS = new Set(["/webhook/vollna", "/health"]);

/** The connection itself comes from this machine. Uses the socket, never X-Forwarded-For, which anyone can fake. */
function fromThisMachine(addr: string | undefined): boolean {
  return !!addr && (addr === "::1" || addr.startsWith("127.") || addr.startsWith("::ffff:127."));
}

/** Where the board lives: localhost when it's local-only, otherwise PUBLIC_URL. */
export const boardBase = config.boardLocalOnly ? `http://localhost:${config.port}` : config.publicUrl;

function tokenMatches(header: string | undefined): boolean {
  if (!header) return false;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(config.webhookToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

function publicJob(r: JobRow) {
  return {
    id: r.id,
    url: r.url,
    title: r.title,
    description: r.description,
    questions: ((JSON.parse(r.raw) as { questions?: string[] | null }).questions ?? []) as string[],
    skills: JSON.parse(r.skills),
    budget_type: r.budget_type,
    budget: r.budget,
    experience: r.experience,
    duration: r.duration,
    client: r.client ? JSON.parse(r.client) : null,
    published: r.published,
    received_at: r.received_at,
    status: r.status,
    analysis: r.analysis ? JSON.parse(r.analysis) : null,
    page: `${boardBase}/jobs/${r.id}`,
  };
}

export function buildServer() {
  const app = Fastify({ logger: true, bodyLimit: 10 * 1024 * 1024 });

  // ---- Sign-in -----------------------------------------------------------------
  app.decorateRequest("user", null);
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 16 * 1024 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  const secureCookie = (req: { protocol: string; headers: Record<string, unknown> }) =>
    req.protocol === "https" || req.headers["x-forwarded-proto"] === "https" || config.publicUrl.startsWith("https:");
  const clearCookie = (req: { protocol: string; headers: Record<string, unknown> }) =>
    `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookie(req) ? "; Secure" : ""}`;

  app.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0];
    // Other machines get a plain 404, as if there were no board here at all.
    if (config.boardLocalOnly && !REMOTE_PATHS.has(path) && !fromThisMachine(req.socket.remoteAddress)) {
      return reply.code(404).type("text/plain").send("Not found");
    }
    if (PUBLIC_PATHS.has(path)) return;
    req.user = sessionUser(readCookie(req.headers.cookie, COOKIE));
    if (req.user) return;
    if (path.startsWith("/api/") && tokenMatches(req.headers.authorization)) return; // scripts with the webhook token
    if (req.method === "GET" && (path === "/" || path.startsWith("/jobs/"))) {
      return reply.redirect(`/login?next=${encodeURIComponent(req.url)}`, 302);
    }
    return reply.code(401).send({ error: "sign-in required" });
  });

  app.get("/login", async (req, reply) => {
    const next = safeNext((req.query as Record<string, unknown>).next);
    if (sessionUser(readCookie(req.headers.cookie, COOKIE))) return reply.redirect(next, 302);
    reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store");
    return renderLogin({ next, noUsers: countUsers() === 0 });
  });

  app.post("/login", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = String(body.username ?? "").trim().slice(0, 64);
    const password = String(body.password ?? "").slice(0, 256);
    const next = safeNext(body.next);
    const page = (error: string, code: number) =>
      reply
        .code(code)
        .type("text/html; charset=utf-8")
        .header("Cache-Control", "no-store")
        .send(renderLogin({ next, username, error, noUsers: countUsers() === 0 }));

    const wait = lockedFor(req.ip, username);
    if (wait) return page(`Too many failed attempts. Try again in ${wait} minute${wait === 1 ? "" : "s"}.`, 429);
    const user = username && password ? checkLogin(username, password) : null;
    if (!user) {
      recordFailure(req.ip, username);
      req.log.warn({ username, ip: req.ip }, "failed sign-in");
      return page("Wrong username or password.", 401);
    }
    clearFailures(req.ip, username);
    const current = readCookie(req.headers.cookie, COOKIE);
    // This browser already holds this account's session (e.g. a second tab on the sign-in page): nothing to do.
    if (sessionUser(current)?.id === user.id) return reply.redirect(next, 303);
    // One session per account: the first one stays until it signs out or expires.
    if (hasActiveSession(user.id)) {
      req.log.warn({ username: user.username, ip: req.ip }, "sign-in refused: account already signed in elsewhere");
      return page(
        `This account is already signed in on another device or browser. Sign out there first. ` +
          `If that isn't possible, run this on the server: npm run user -- signout ${user.username}`,
        409,
      );
    }
    // Another account signed in in this browser is signed out, so its session isn't left behind blocking it.
    deleteSession(current);
    const token = createSession(user.id);
    reply.header(
      "Set-Cookie",
      `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secureCookie(req) ? "; Secure" : ""}`,
    );
    req.log.info({ username: user.username }, "signed in");
    return reply.redirect(next, 303);
  });

  app.post("/logout", async (req, reply) => {
    deleteSession(readCookie(req.headers.cookie, COOKIE));
    reply.header("Set-Cookie", clearCookie(req));
    return reply.redirect("/login", 303);
  });

  // ---- Vollna webhook ------------------------------------------------------
  app.post("/webhook/vollna", async (req, reply) => {
    if (!tokenMatches(req.headers.authorization)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const body = (req.body ?? {}) as VollnaWebhookPayload;
    const projects = Array.isArray(body.projects) ? body.projects : [];
    const filterName = body.filter?.name ?? null;

    let added = 0;
    let duplicates = 0;
    let invalid = 0;
    for (const p of projects) {
      if (!isValidProject(p)) {
        invalid++;
        continue;
      }
      const id = insertJob(p, filterName);
      if (id == null) duplicates++;
      else {
        added++;
        emitJobEvent({ type: "new", id });
        enqueue(id); // analysis runs after we reply; Vollna times out at 10s
      }
    }
    req.log.info({ received: projects.length, added, duplicates, invalid, filter: filterName }, "vollna webhook");
    return { ok: true, received: projects.length, added, duplicates, invalid };
  });

  // ---- Website ---------------------------------------------------------------
  const PAGE_SIZE = 30;

  function listFromQuery(query: unknown) {
    const q = query as Record<string, string | undefined>;
    let page = Math.max(1, Math.floor(Number(q.page)) || 1);
    const filters = {
      q: q.q?.trim() || undefined,
      category: q.category || undefined,
      all: q.all === "1",
      minClient: q.minClient ? Number(q.minClient) : undefined,
    };
    const fetchPage = (p: number) =>
      listJobs({ ...filters, includeNonSoftware: filters.all, limit: PAGE_SIZE, offset: (p - 1) * PAGE_SIZE });
    let { rows, total } = fetchPage(page);
    // Past the end (e.g. a filter shrank the results): show the last page instead of an empty one.
    const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > lastPage) {
      page = lastPage;
      ({ rows, total } = fetchPage(page));
    }
    return { rows, total, f: { ...filters, page, pageSize: PAGE_SIZE } };
  }

  app.get("/", async (req, reply) => {
    const { rows, total, f } = listFromQuery(req.query);
    reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store");
    return renderList(rows, total, f, req.user?.username);
  });

  // Just the job list (cards + pager), re-fetched by the page on live updates.
  app.get("/fragments/list", async (req, reply) => {
    const { rows, total, f } = listFromQuery(req.query);
    reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store");
    return renderListBody(rows, total, f);
  });

  // Expanded-row details for one job, loaded when a row is opened.
  app.get("/fragments/job/:id", async (req, reply) => {
    const job = getJob(Number((req.params as { id: string }).id));
    if (!job) return reply.code(404).type("text/plain").send("Job not found");
    reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store");
    return renderJobDetail(job);
  });

  // Server-Sent Events: pushes {type, id} whenever a job arrives or finishes analysis.
  app.get("/events", (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // disable proxy buffering (nginx)
    });
    res.write("retry: 3000\n\n");
    const send = (s: string) => {
      if (!res.writableEnded) res.write(s); // writing after end() would raise an unhandled error
    };
    const off = onJobEvent((e) => send(`event: job\ndata: ${JSON.stringify(e)}\n\n`));
    const token = readCookie(req.headers.cookie, COOKIE);
    const cleanup = () => {
      clearInterval(ping);
      off();
    };
    const ping = setInterval(() => {
      // Session ended (npm run user -- signout/passwd, or expired): close the stream. The browser's
      // reconnect then fails without a session, and the page goes to sign-in.
      if (!sessionUser(token)) {
        cleanup();
        res.end();
        return;
      }
      send(": ping\n\n");
    }, 25_000);
    res.on("close", cleanup);
  });

  app.get("/jobs/:id", async (req, reply) => {
    const job = getJob(Number((req.params as { id: string }).id));
    if (!job) return reply.code(404).type("text/plain").send("Job not found");
    reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store");
    return renderJob(job, req.user?.username);
  });

  // ---- JSON API --------------------------------------------------------------
  app.get("/api/jobs", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 30));
    const { rows, total } = listJobs({
      q: q.q,
      category: q.category,
      includeNonSoftware: q.all === "1",
      minClient: q.minClient ? Number(q.minClient) : undefined,
      limit,
      offset: Math.max(0, Number(q.offset) || 0),
    });
    return { total, jobs: rows.map(publicJob) };
  });

  app.get("/api/jobs/:id", async (req, reply) => {
    const job = getJob(Number((req.params as { id: string }).id));
    if (!job) return reply.code(404).send({ error: "not found" });
    return publicJob(job);
  });

  // Re-run analysis for a job (protected by the webhook token).
  app.post("/api/jobs/:id/reanalyze", async (req, reply) => {
    if (!tokenMatches(req.headers.authorization)) return reply.code(401).send({ error: "unauthorized" });
    const id = Number((req.params as { id: string }).id);
    if (!getJob(id)) return reply.code(404).send({ error: "not found" });
    resetToPending(id);
    enqueue(id);
    return { ok: true };
  });

  app.get("/health", async () => ({ ok: true, queue: queueSize() }));

  return app;
}
