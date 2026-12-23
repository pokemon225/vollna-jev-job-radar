import { config } from "./config.js";
import { getMeta, recordOutage, setMeta } from "./db.js";
import { countUsers } from "./auth.js";
import { requeuePending, setQueueLogger } from "./queue.js";
import { buildServer } from "./server.js";
import { startTelegram } from "./telegram.js";

const app = buildServer();
setQueueLogger(app.log);

// Heartbeat: saved every minute. A gap of more than 2 minutes at startup means the server was down,
// and that span is recorded so `npm run sync` can fetch the jobs Vollna couldn't deliver.
const lastBeat = getMeta("heartbeat");
const startedAt = new Date();
if (lastBeat && startedAt.getTime() - Date.parse(lastBeat) > 120_000) {
  recordOutage(lastBeat, startedAt.toISOString());
  const mins = Math.round((startedAt.getTime() - Date.parse(lastBeat)) / 60000);
  app.log.warn(`server was down from ${lastBeat} to ${startedAt.toISOString()} (${mins} min). Run "npm run sync" to fetch jobs posted meanwhile.`);
}
setMeta("heartbeat", startedAt.toISOString());
setInterval(() => setMeta("heartbeat", new Date().toISOString()), 60_000).unref();

if (countUsers() === 0) app.log.warn('no accounts yet, so nobody can sign in to the board. Create one with: npm run user -- add <name>');

const stopTelegram = await startTelegram(app.log);
await app.listen({ port: config.port, host: config.host });
if (config.boardLocalOnly) {
  app.log.info(`board: http://localhost:${config.port} (this machine only; other machines can reach only /webhook/vollna and /health)`);
}
const n = requeuePending();
if (n) app.log.info(`re-queued ${n} pending job(s) for analysis`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    app.log.info(`${sig} received, shutting down`);
    stopTelegram();
    app.close().finally(() => process.exit(0));
  });
}
