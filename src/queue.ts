// Small in-process analysis queue. Jobs are persisted in SQLite with status
// 'pending', so anything not yet analyzed is re-queued on restart.
import { config } from "./config.js";
import { getJob, markFailed, pendingJobIds, saveAnalysis } from "./db.js";
import { analyzeJob, JevError } from "./jev.js";
import { emitJobEvent } from "./events.js";
import type { VollnaProject } from "./vollna.js";

const MAX_ATTEMPTS = 5;
const queue: number[] = [];
const queued = new Set<number>();
let running = 0;

type Logger = { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
let log: Logger = console as unknown as Logger;
export function setQueueLogger(l: Logger) {
  log = l;
}

export function enqueue(id: number): void {
  if (queued.has(id)) return;
  queued.add(id);
  queue.push(id);
  pump();
}

export function requeuePending(): number {
  const ids = pendingJobIds();
  ids.forEach(enqueue);
  return ids.length;
}

export function queueSize(): number {
  return queue.length + running;
}

function pump(): void {
  while (running < config.analysisConcurrency && queue.length) {
    const id = queue.shift()!;
    running++;
    work(id)
      .catch((err) => log.error({ err, id }, "queue worker crashed"))
      .finally(() => {
        running--;
        queued.delete(id);
        pump();
      });
  }
}

async function work(id: number): Promise<void> {
  const row = getJob(id);
  if (!row || row.status !== "pending") return;
  const project = JSON.parse(row.raw) as VollnaProject;
  try {
    const analysis = await analyzeJob(project);
    saveAnalysis(id, analysis);
    emitJobEvent({ type: "analyzed", id, software: analysis.isSoftware >= config.softwareThreshold });
    log.info(
      { id, category: analysis.category.value, isSoftware: analysis.isSoftware, usage: analysis.usage },
      "job analyzed",
    );
  } catch (err) {
    const attempt = row.attempts + 1;
    const retryable = err instanceof JevError ? err.retryable : true;
    const final = !retryable || attempt >= MAX_ATTEMPTS;
    markFailed(id, String((err as Error).message ?? err), final);
    log.error({ id, attempt, final, err: (err as Error).message }, "job analysis failed");
    if (final) emitJobEvent({ type: "failed", id });
    if (!final) {
      const delay = Math.min(60_000, 2_000 * 2 ** (attempt - 1));
      setTimeout(() => enqueue(id), delay).unref();
    }
  }
}
