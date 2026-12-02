// Sends scripts/sample-payload.json to the local webhook, the way Vollna would.
// Usage: npm run send-sample [-- http://localhost:3000]
import { readFileSync, existsSync } from "node:fs";
if (existsSync(".env")) process.loadEnvFile(".env");
const base = process.argv[2] ?? `http://localhost:${process.env.PORT ?? 3000}`;
const res = await fetch(`${base}/webhook/vollna`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.WEBHOOK_TOKEN}` },
  body: readFileSync(new URL("./sample-payload.json", import.meta.url)),
});
console.log(res.status, await res.text());
