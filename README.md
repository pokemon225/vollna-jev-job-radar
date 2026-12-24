# Vollna → Jev → Jobs board

This service receives new Upwork jobs from a **Vollna** webhook. It analyzes each job with **TypeSafe AI's Jev** model and publishes the jobs on a small website.

```
Vollna ──POST /webhook/vollna──▶ store in SQLite (dedup by Upwork URL) ──▶ reply 200 right away
                                         │
                                         ▼ (background queue, retries)
                                  Jev  POST api.typesafe.ai/v1/systemone
                                         │
                                         ▼
                           Website  /  ·  /jobs/:id  ·  /api/jobs
```

## What Jev answers for each job

All questions are sent in one System One call. The code is in `src/jev.ts`.

| Key | Type | Meaning |
|---|---|---|
| `is_software` | noul | Probability that this is a software job. The board hides jobs below `SOFTWARE_THRESHOLD`. |
| `category` | choice | One of: frontend, full-stack, mobile, AI/ML, data, DevOps, automation, CMS, blockchain, desktop, QA, other, not software |
| `complexity` | score | Project size, from trivial to very large |
| `clarity` | score | How well the job description defines the work |
| `client_quality` | score | Based on payment verification, spend, hire rate, reviews and recent hires |
| `budget_fit` | score | Whether the budget matches the scope |
| `red_flags` | noul | Probability of scam signals, such as asking to move off-platform or unpaid test work |

To change what is analyzed, edit `QUESTIONS` in `src/jev.ts`.

## Setup

Requires Node 22 or later.

```bash
npm install
cp .env.example .env    # then fill in TYPESAFE_API_KEY and WEBHOOK_TOKEN
npm run dev             # http://localhost:3077 (PORT in .env)
npm run send-sample     # posts scripts/sample-payload.json like Vollna would
```

`npm run dev` restarts whenever you edit a file. To run the server for real, use `npm start`. It compiles to `dist/` first and then runs the compiled code.

The project uses Node's built-in `node:sqlite`. The npm scripts pass `--experimental-sqlite`, which Node versions before 22.13 need.

## Connecting Vollna

1. Deploy the service, or expose it locally (for example with `cloudflared tunnel --url http://localhost:3077` or `ngrok http 3077`).
2. In Vollna go to **Dashboard → Notifications → Add notification → Webhook**.
3. For **URL**, enter `https://<your-host>/webhook/vollna`.
4. For **Authentication**, choose **Bearer token** and paste the `WEBHOOK_TOKEN` value from `.env`.
5. Choose your filters, save, then click **Send test**.

Vollna sends one POST per alert, with every new job in `projects[]`. Its `url` field is a vollna.com tracking redirect. The service extracts the real `upwork.com/jobs/~…` URL from it and uses that URL to detect duplicate jobs.

## Endpoints

| Method | Path | |
|---|---|---|
| POST | `/webhook/vollna` | Vollna webhook. Requires `Authorization: Bearer <WEBHOOK_TOKEN>`. |
| GET | `/` | Jobs board. Query params: `q`, `category`, `minClient`, `all=1` (include non-software jobs), `page`. |
| GET | `/jobs/:id` | Job detail: description, skills, screening questions, client details, recent hires, analysis. |
| GET | `/api/jobs`, `/api/jobs/:id` | JSON API (same filters, plus `limit` and `offset`). |
| POST | `/api/jobs/:id/reanalyze` | Re-runs the Jev analysis. Uses the same Bearer token. |
| GET | `/events` | Server-Sent Events stream: `event: job` with `{"type":"new"|"analyzed"|"failed","id":N}`. |
| GET | `/fragments/list` | The list HTML only (same query params as `/`), used by the live refresh. |
| GET | `/health` | Health check and queue size. |

## Live updates

Open pages update without a reload. The list page subscribes to `/events`:
- When a job arrives or finishes analysis, the page re-fetches the list with your current filters and highlights new jobs.
- On page 2 and later, a "New jobs arrived" button appears instead.
- If the tab is in the background, its title shows how many new jobs arrived, e.g. `(3)`.
- The **Live** dot in the header is green when the page is connected.
- An open job page reloads when that job's analysis finishes.

If you put the app behind nginx, turn off buffering for `/events` (`proxy_buffering off;`). The app also sends `X-Accel-Buffering: no`.

## Telegram notifications

Anyone can open the bot in Telegram and press **Start** to get each new **software** job as soon as Jev has analyzed it. Jobs Jev classifies as not software are never sent, which is usually under a second after Vollna delivers it.

Setup (once):
1. In Telegram, open **@BotFather**, send `/newbot`, and copy the token it gives you.
2. Put the token in `.env` as `TELEGRAM_BOT_TOKEN=...` and restart the app.
3. Share the bot's link (`t.me/<your bot username>`). Each person presses **Start**.

Bot commands:

| Command | What it does |
|---|---|
| `/start` | Subscribe to new software jobs |
| `/stop` | Unsubscribe |
| `/latest` | The 5 most recent software jobs |
| `/status` | Your subscription and chat id |
| `/help` | List commands |

The bot also works in groups: add it to a group and send `/start` there.

Each message shows:
- the title, linked to Upwork, with 🟢 for software, or ⚠️ if the analysis failed (sent because it may be software)
- budget, duration and experience level
- client pay score, total spent, hires, hire rate, country and payment verification
- Jev's software probability, category and red flags
- skills and the start of the description
- buttons: **Open on Upwork**, plus **Details** for the board page when `PUBLIC_URL` isn't localhost and `BOARD_LOCAL_ONLY` is off

Settings:
- Subscribers are stored in the `telegram_subscribers` table. Anyone who blocks the bot is removed automatically.
- `TELEGRAM_CHAT_IDS` (optional) lists chats that always get jobs, without needing `/start`.
- Each job is sent once, even if it is re-analyzed. Jobs that arrived before someone subscribed are not sent; `/latest` shows recent ones.
- Messages are paced to stay inside Telegram's limits (about 1 per second per chat, 30 per second in total).

The bot uses long polling, so it needs no public URL or webhook. Run only one copy of the app per bot token: Telegram allows a single poller, and a second copy logs a warning and pauses its commands.

## Accounts and sign-in

The board is private: opening it shows a sign-in page, and every page, the live updates and the `/api/jobs` API need a signed-in user. Only these are open:
- `/login`
- `/webhook/vollna`, which has its own token
- `/health`, for uptime monitors

Scripts can still call `/api/...` with `Authorization: Bearer <WEBHOOK_TOKEN>`.

Manage accounts on the server (there's no public sign-up):

```
npm run user -- add alice                 # asks you to type a password (hidden, twice); press Enter to get a generated one
npm run user -- add alice 'MyPassword1'   # or give it right away (8+ characters)
npm run user -- passwd alice              # new password, asked the same way; signs alice out on all devices
npm run user -- signout alice             # end alice's session, so the account can sign in again on another device
npm run user -- remove alice
npm run user -- list
```

Put the password straight after the name. On Windows PowerShell, npm drops a `--password` flag. Typing it at the prompt keeps it out of your shell history.

Details:
- **Passwords:** stored as salted scrypt hashes.
- **Sessions:** last 30 days, in an HttpOnly cookie. Only a hash of the session token is stored.
- **One session per account:** while an account is signed in on one device or browser, signing in anywhere else is refused until it signs out there (or the session expires). Tabs in the same browser share one session. If the cookie is lost without signing out (cleared browsing data, a private window), end the session on the server with `npm run user -- signout <name>`. `npm run user -- list` shows who is signed in.
- **Wrong passwords:** after 5 failed attempts in 15 minutes, that IP and that username are locked for 15 minutes.
- **Usernames:** not case-sensitive.
- **HTTPS:** if `PUBLIC_URL` starts with `https://`, or a proxy sends `X-Forwarded-Proto: https`, the cookie is marked `Secure`. Over plain `http://` the password travels unencrypted, so put the site behind HTTPS (e.g. nginx or Caddy with a certificate) once it's on a domain.
- **Read status** ("I read this job") is still kept per browser, not per account.

### Board on this machine only (`BOARD_LOCAL_ONLY=true`)

With this setting, the board, the sign-in page and the API answer only on the server itself, at `http://localhost:PORT`. Requests from other machines get a plain 404. Only `/webhook/vollna` and `/health` stay reachable from outside, so Vollna keeps delivering jobs and Telegram keeps notifying. The Telegram **Details** button is left out, since its link would only open on the server.

The check uses the connection's own address. A faked `X-Forwarded-For` header doesn't get around it. Open the board as `localhost`, not as the server's public IP: from the server itself, the public IP doesn't count as local.

## Catching up after downtime (`npm run sync`)

While the server is down, Vollna can't deliver jobs to it, and it only re-sends some of them afterwards. `npm run sync` fetches the jobs you missed from the Vollna API and adds them to the board.

```
npm run sync                     # jobs since the last outage (or the newest saved job)
npm run sync -- --since 6h       # last 6 hours (also 90m, 2d, or an ISO time like 2026-12-09T08:00:00Z)
npm run sync -- --max 100        # at most 100 jobs per filter
npm run sync -- --filter 123     # only this Vollna filter id
```

How it works:
- The server saves a heartbeat every minute. When it starts after more than 2 minutes without one, it records the outage and logs `server was down from … to …`. The sync starts from the oldest outage it hasn't caught up on yet, and marks it done afterwards.
- With no outage recorded, it starts from the newest saved job.
- It syncs the Vollna filters whose jobs are already on the board, or the ids in `VOLLNA_FILTER_IDS` / `--filter`.
- Jobs already in the database are skipped.
- If the server is running, the jobs go through its own webhook, so they are analyzed, appear live, and are sent to Telegram like any other job. If it isn't, they are saved as pending and analyzed when the server starts.

Setup: create a token in Vollna (profile menu → **API Tokens**) and put it in `.env` as `VOLLNA_API_TOKEN=...`. API access comes with Vollna's Agency plan, or as an add-on on other plans.

Costs and limits: each job the API returns uses 1 Vollna project credit the first time it is returned in a billing period (the API add-on includes 10,000 a month). Jobs are fetched 20 per request, so a sync may use up to 19 credits on jobs just outside the time range. The API allows 30 requests a minute; the sync waits and retries if it hits that.

## Notes

- Jobs are saved before they are analyzed. Jobs still waiting for analysis are re-queued when the service restarts. Jev errors 429, 529 and 5xx are retried with backoff, up to 5 attempts.
- Vollna does not sign its webhooks. The Bearer token is the only authentication, so serve the endpoint over HTTPS.
