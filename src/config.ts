import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name} (see .env.example)`);
  return v;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? "0.0.0.0",
  publicUrl: (process.env.PUBLIC_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  webhookToken: required("WEBHOOK_TOKEN"),
  typesafe: {
    apiKey: required("TYPESAFE_API_KEY"),
    model: process.env.TYPESAFE_MODEL ?? "jev-latest",
    baseUrl: (process.env.TYPESAFE_BASE_URL ?? "https://api.typesafe.ai").replace(/\/$/, ""),
  },
  softwareThreshold: Number(process.env.SOFTWARE_THRESHOLD ?? 0.5),
  analysisConcurrency: Math.max(1, Number(process.env.ANALYSIS_CONCURRENCY ?? 2)),
  dbPath: process.env.DB_PATH ?? "data/jobs.db",
  // true = the board, sign-in page and API answer only on this machine (http://localhost:PORT);
  // Vollna's webhook and /health stay reachable from outside.
  boardLocalOnly: /^(1|true|yes|on)$/i.test(process.env.BOARD_LOCAL_ONLY?.trim() ?? ""),
  vollna: {
    // Vollna API token for `npm run sync` (dashboard → profile menu → API Tokens). Optional.
    apiToken: process.env.VOLLNA_API_TOKEN?.trim() ?? "",
    apiBase: (process.env.VOLLNA_API_BASE ?? "https://api.vollna.com/v1").replace(/\/$/, ""),
    // Filters to sync (comma-separated ids). Empty = the filters whose jobs are already in the database.
    filterIds: (process.env.VOLLNA_FILTER_IDS ?? "").split(",").map((s) => Number(s.trim())).filter((n) => n > 0),
  },
  telegram: {
    // Empty token = Telegram bot disabled.
    botToken: process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "",
    // Chats that receive job notifications (comma-separated ids). Send /start to the bot to see yours.
    chatIds: (process.env.TELEGRAM_CHAT_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  },
};
