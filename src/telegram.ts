// Telegram bot: anyone can /start it to get every new job as soon as Jev has analyzed it.
// Subscribers are stored in the database; /stop unsubscribes. Uses the Bot API over long
// polling, so it needs no public URL. Disabled when TELEGRAM_BOT_TOKEN is empty.
import { config } from "./config.js";
import {
  claimNotification,
  getJob,
  getSubscriber,
  listJobs,
  listSubscribers,
  setSubscriberMode,
  subscribe,
  unsubscribe,
  type JobRow,
} from "./db.js";
import { onJobEvent } from "./events.js";
import type { JobAnalysis } from "./jev.js";
import type { VollnaClientDetails, VollnaProject } from "./vollna.js";
import { catName, clientPayScore, formatBudget } from "./views.js";

type Log = { info: (m: string) => void; warn: (m: string) => void; error: (m: string) => void };

const API = `https://api.telegram.org/bot${config.telegram.botToken}`;
const PER_CHAT_GAP_MS = 1100; // Telegram allows about 1 message per second per chat...
const GLOBAL_GAP_MS = 40; // ...and about 30 per second in total.

class TelegramError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

async function call<T>(method: string, body: object, timeoutMs = 15000): Promise<T> {
  const res = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await res.json()) as {
    ok: boolean;
    result: T;
    description?: string;
    error_code?: number;
    parameters?: { retry_after?: number };
  };
  if (!data.ok) {
    throw new TelegramError(`${method}: ${data.description ?? res.status}`, data.error_code ?? res.status, data.parameters?.retry_after);
  }
  return data.result;
}

// ---------- message formatting ----------

const h = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const pct = (p: number) => `${Math.round(p * 100)}%`;

function parse<T>(json: string | null): T | null {
  try {
    return json ? (JSON.parse(json) as T) : null;
  } catch {
    return null;
  }
}

function flag(iso?: string | null): string {
  if (!iso || !/^[A-Za-z]{2}$/.test(iso)) return "";
  return String.fromCodePoint(...[...iso.toUpperCase()].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

/** Telegram rejects button URLs that point at localhost, so the board link is only added for a real domain. */
function boardUrl(id: number): string | null {
  try {
    const u = new URL(`${config.publicUrl}/jobs/${id}`);
    if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function formatJobMessage(r: JobRow): { text: string; buttons: { text: string; url: string }[] } {
  const raw = parse<VollnaProject>(r.raw);
  const c = parse<VollnaClientDetails>(r.client);
  const a = parse<JobAnalysis>(r.analysis);
  const lines: string[] = [];

  // Headline: software verdict + title linked to Upwork.
  let mark = "🆕";
  if (r.status === "analyzed" && a) mark = a.isSoftware >= config.softwareThreshold ? "🟢" : "🔴";
  else if (r.status === "failed") mark = "⚠️";
  lines.push(`${mark} <b><a href="${h(r.url)}">${h(r.title)}</a></b>`);

  // Budget and duration.
  const budget = formatBudget(r, raw);
  const type = r.budget_type === "hourly" ? "Hourly" : r.budget_type === "fixed" ? "Fixed" : "";
  const job = [
    `💰 ${budget ? `<b>${h(budget)}</b>${type ? ` ${type}` : ""}` : "Budget not disclosed"}`,
    r.duration ? `⏱ ${h(r.duration)}` : "",
    r.experience ? h(r.experience) : "",
  ].filter(Boolean);
  lines.push(job.join(" · "));

  // Client: pay score, spent, hires, hire rate, location.
  if (c) {
    const pay = clientPayScore(c);
    const spent = Number(c.total_spent ?? 0);
    const parts = [
      pay ? `Score <b>${pay.score}/10</b>` : "New client (not scored)",
      Number.isFinite(spent) && spent > 0 ? `spent ${usd(spent)}${pay?.avg ? ` (avg ${usd(pay.avg)}/hire)` : ""}` : "no spend yet",
      c.total_hires != null ? `${c.total_hires} hire${c.total_hires === 1 ? "" : "s"}` : "",
      c.hire_rate != null ? `${pct(c.hire_rate)} hire rate` : "",
      c.country?.name ? `${flag(c.country.iso_code2)} ${h(c.country.name)}`.trim() : "",
      c.payment_method_verified ? "✅ payment verified" : c.payment_method_verified === false ? "❌ payment not verified" : "",
    ].filter(Boolean);
    lines.push(`👤 ${parts.join(" · ")}`);
  }

  // Jev verdict.
  if (r.status === "analyzed" && a) {
    lines.push(
      `🧠 Software ${pct(a.isSoftware)} · ${h(catName(a.category.value))}` +
        (a.redFlags >= 0.5 ? ` · 🚩 red flags ${pct(a.redFlags)}` : ""),
    );
  } else if (r.status === "failed") {
    lines.push(`🧠 Analysis failed${r.error ? `: ${h(r.error.slice(0, 120))}` : ""}`);
  }

  const skills = parse<string[]>(r.skills) ?? [];
  if (skills.length) lines.push(`🏷 ${h(skills.slice(0, 10).join(", "))}`);

  const desc = (r.description ?? "").replace(/\s+/g, " ").trim();
  if (desc) lines.push("", h(desc.length > 450 ? `${desc.slice(0, 450)}…` : desc));

  const buttons = [{ text: "Open on Upwork", url: r.url }];
  const board = boardUrl(r.id);
  if (board) buttons.push({ text: "Details", url: board });
  return { text: lines.join("\n"), buttons };
}

// ---------- sending (queued, rate-limited) ----------

type Outgoing = { chatId: string; text: string; buttons?: { text: string; url: string }[] };
const outbox: Outgoing[] = [];
const lastSent = new Map<string, number>();
let sending = false;
let lastAny = 0;
let log: Log = console;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function send(m: Outgoing): void {
  outbox.push(m);
  if (!sending) void drain();
}

async function drain(): Promise<void> {
  sending = true;
  while (outbox.length) {
    const m = outbox[0];
    const wait = Math.max((lastSent.get(m.chatId) ?? 0) + PER_CHAT_GAP_MS, lastAny + GLOBAL_GAP_MS) - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      await call("sendMessage", {
        chat_id: m.chatId,
        text: m.text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(m.buttons?.length ? { reply_markup: { inline_keyboard: [m.buttons] } } : {}),
      });
      outbox.shift();
    } catch (e) {
      if (e instanceof TelegramError && e.code === 429) {
        await sleep(((e.retryAfter ?? 5) + 1) * 1000); // flood limit: wait and resend
        continue;
      }
      if (e instanceof TelegramError && (e.code === 403 || (e.code === 400 && /chat not found/i.test(e.message)))) {
        // The user blocked the bot or the chat is gone: stop sending to it.
        if (unsubscribe(m.chatId)) log.info(`telegram: chat ${m.chatId} blocked the bot; unsubscribed`);
        for (let i = outbox.length - 1; i > 0; i--) if (outbox[i].chatId === m.chatId) outbox.splice(i, 1);
      } else {
        log.error(`telegram: could not send to chat ${m.chatId}: ${(e as Error).message}`);
      }
      outbox.shift();
    }
    lastSent.set(m.chatId, Date.now());
    lastAny = Date.now();
  }
  sending = false;
}

// ---------- job notifications ----------

const isSoftware = (r: JobRow) => r.status !== "analyzed" || (r.is_software ?? 0) >= config.softwareThreshold;

/** Who gets this job: subscribers (by their mode) plus the fixed TELEGRAM_CHAT_IDS. */
function recipients(r: JobRow): string[] {
  const ids = new Set<string>();
  // "software" mode skips only jobs Jev classified as not software; failed analyses are still sent.
  for (const s of listSubscribers()) if (s.mode === "all" || isSoftware(r)) ids.add(s.chat_id);
  if (config.telegram.notify === "all" || isSoftware(r)) for (const id of config.telegram.chatIds) ids.add(id);
  return [...ids];
}

function notifyJob(id: number): void {
  const r = getJob(id);
  if (!r) return;
  const to = recipients(r);
  if (!to.length) return;
  if (!claimNotification(id)) return; // already sent (e.g. a manual re-analysis)
  const { text, buttons } = formatJobMessage(r);
  for (const chatId of to) send({ chatId, text, buttons });
}

// ---------- commands (long polling) ----------

interface Update {
  update_id: number;
  message?: {
    chat: { id: number; type: string; title?: string; username?: string; first_name?: string; last_name?: string };
    text?: string;
  };
}

const HELP = [
  "<b>Software Jobs Radar</b>: Upwork jobs in real time, analyzed by Jev.",
  "",
  "/start – get a message for every new job",
  "/stop – stop the messages",
  "/software – only jobs Jev classifies as software",
  "/all – every job",
  "/latest – the 5 most recent jobs",
  "/status – your current setting",
  "/help – this message",
].join("\n");

const modeText = (mode: "all" | "software") => (mode === "software" ? "only software jobs" : "every new job");

function chatName(c: NonNullable<Update["message"]>["chat"]): string | null {
  return c.title ?? (c.username ? `@${c.username}` : [c.first_name, c.last_name].filter(Boolean).join(" ") || null);
}

function handleCommand(m: NonNullable<Update["message"]>): void {
  const chatId = String(m.chat.id);
  const cmd = (m.text ?? "").trim().split(/\s+/)[0].replace(/@\w+$/, "").toLowerCase();
  const sub = getSubscriber(chatId);

  switch (cmd) {
    case "/start": {
      const isNew = subscribe(chatId, chatName(m.chat), config.telegram.notify);
      const mode = getSubscriber(chatId)!.mode;
      if (isNew) log.info(`telegram: new subscriber ${chatId} (${chatName(m.chat) ?? "?"})`);
      send({
        chatId,
        text: `${isNew ? "✅ Subscribed!" : "✅ You're already subscribed."} You'll get ${modeText(mode)} here as soon as it's posted.\n\n${HELP}`,
      });
      return;
    }
    case "/stop":
      send({ chatId, text: unsubscribe(chatId) ? "🔕 Stopped. Send /start to subscribe again." : "You weren't subscribed. Send /start to subscribe." });
      return;
    case "/software":
    case "/all": {
      const mode = cmd === "/software" ? "software" : "all";
      if (!sub) subscribe(chatId, chatName(m.chat), mode);
      else setSubscriberMode(chatId, mode);
      send({ chatId, text: `👍 You'll now get ${modeText(mode)}.` });
      return;
    }
    case "/status":
    case "/id":
      send({
        chatId,
        text: `${sub ? `🔔 Subscribed: ${modeText(sub.mode)}.` : "🔕 Not subscribed. Send /start."}\nChat id: <code>${h(chatId)}</code>`,
      });
      return;
    case "/latest": {
      const { rows } = listJobs({ includeNonSoftware: (sub?.mode ?? config.telegram.notify) === "all", limit: 5 });
      if (!rows.length) return send({ chatId, text: "No jobs yet." });
      for (const r of rows.reverse()) send({ chatId, ...formatJobMessage(r) });
      return;
    }
    default:
      if (cmd.startsWith("/") || m.chat.type === "private") send({ chatId, text: HELP });
  }
}

let polling = false;

async function pollLoop(): Promise<void> {
  let offset = 0;
  while (polling) {
    try {
      const updates = await call<Update[]>("getUpdates", { offset, timeout: 50, allowed_updates: ["message"] }, 60000);
      for (const u of updates) {
        offset = u.update_id + 1;
        const m = u.message;
        if (m?.text) handleCommand(m);
      }
    } catch (e) {
      if (!polling) break;
      const err = e as Error;
      if (err instanceof TelegramError && err.code === 409) {
        log.warn("telegram: another copy of this bot is polling (or a webhook is set); commands paused for 30s");
        await sleep(30000);
      } else {
        if (err.name !== "TimeoutError") log.warn(`telegram: polling error: ${err.message}`);
        await sleep(5000);
      }
    }
  }
}

/** Starts the bot. Returns a stop function. */
export async function startTelegram(logger: Log): Promise<() => void> {
  log = logger;
  if (!config.telegram.botToken) {
    log.info("telegram: disabled (TELEGRAM_BOT_TOKEN not set)");
    return () => {};
  }
  try {
    const me = await call<{ username: string }>("getMe", {});
    log.info(`telegram: bot @${me.username} ready; ${listSubscribers().length} subscriber(s). Anyone can send /start to subscribe.`);
  } catch (e) {
    log.error(`telegram: bot token rejected, bot disabled: ${(e as Error).message}`);
    return () => {};
  }

  // A job is sent once Jev has analyzed it (usually under a second after it arrives),
  // or once its analysis has finally failed, so the message carries the verdict.
  const off = onJobEvent((e) => {
    if (e.type === "analyzed" || e.type === "failed") notifyJob(e.id);
  });
  polling = true;
  void pollLoop();
  return () => {
    polling = false;
    off();
  };
}
