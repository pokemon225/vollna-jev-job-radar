import { config } from "./config.js";
import { requeuePending, setQueueLogger } from "./queue.js";
import { buildServer } from "./server.js";
import { startTelegram } from "./telegram.js";

const app = buildServer();
setQueueLogger(app.log);

const stopTelegram = await startTelegram(app.log);
await app.listen({ port: config.port, host: config.host });
const n = requeuePending();
if (n) app.log.info(`re-queued ${n} pending job(s) for analysis`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    app.log.info(`${sig} received, shutting down`);
    stopTelegram();
    app.close().finally(() => process.exit(0));
  });
}
