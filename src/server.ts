import Fastify from "fastify";
import { timingSafeEqual } from "node:crypto";
import { config } from "./config.js";
import { getJob, insertJob, listJobs, resetToPending, type JobRow } from "./db.js";
import { enqueue, queueSize } from "./queue.js";
import { renderJob, renderJobDetail, renderList, renderListBody } from "./views.js";
import { emitJobEvent, onJobEvent } from "./events.js";
import { isValidProject, type VollnaWebhookPayload } from "./vollna.js";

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
    page: `${config.publicUrl}/jobs/${r.id}`,
  };
}

export function buildServer() {
  const app = Fastify({ logger: true, bodyLimit: 10 * 1024 * 1024 });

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
    reply.type("text/html; charset=utf-8");
    return renderList(rows, total, f);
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
    const off = onJobEvent((e) => res.write(`event: job\ndata: ${JSON.stringify(e)}\n\n`));
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      off();
    });
  });

  app.get("/jobs/:id", async (req, reply) => {
    const job = getJob(Number((req.params as { id: string }).id));
    if (!job) return reply.code(404).type("text/plain").send("Job not found");
    reply.type("text/html; charset=utf-8");
    return renderJob(job);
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
