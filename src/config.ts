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
  telegram: {
    // Empty token = Telegram bot disabled.
    botToken: process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "",
    // Chats that receive job notifications (comma-separated ids). Send /start to the bot to see yours.
    chatIds: (process.env.TELEGRAM_CHAT_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    // "all" = every job; "software" = only jobs Jev classifies as software.
    notify: process.env.TELEGRAM_NOTIFY === "software" ? ("software" as const) : ("all" as const),
  },
};
