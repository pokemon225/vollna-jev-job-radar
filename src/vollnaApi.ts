// Vollna REST API client (https://www.vollna.com/docs/api-reference/introduction.md), used by
// `npm run sync` to fetch jobs that were posted while this server was down.
// Needs an API token (Vollna dashboard → profile menu → API Tokens). API access comes with the
// Agency plan, or as a paid add-on on other plans. Each job returned costs 1 project credit
// the first time it is returned in a billing period.
import { config } from "./config.js";
import { shortUpworkUrl, type VollnaClientDetails, type VollnaProject, type VollnaWorkHistoryItem } from "./vollna.js";

export class VollnaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
  const url = new URL(config.vollna.apiBase + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      headers: { "X-API-TOKEN": config.vollna.apiToken, accept: "application/json" },
      signal: AbortSignal.timeout(30000),
    });
    if (res.status === 429 && attempt <= 3) {
      await sleep(20000 * attempt); // 30 requests/minute per subscription
      continue;
    }
    const text = await res.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const detail = body?.message || body?.error || text.slice(0, 200) || res.statusText;
      const hint =
        res.status === 401
          ? " (check VOLLNA_API_TOKEN)"
          : res.status === 402
            ? " (no API access on this plan, or project credits used up)"
            : res.status === 403
              ? " (this token can't use the API)"
              : "";
      throw new VollnaApiError(`Vollna API ${res.status} on ${path}: ${detail}${hint}`, res.status);
    }
    return body as T;
  }
}

export interface ApiFilter {
  id: number;
  name: string;
}

export async function listFilters(): Promise<ApiFilter[]> {
  return (await get<{ data: ApiFilter[] }>("/filters")).data ?? [];
}

/** One job as GET /filters/{id}/projects returns it (camelCase; differs from the webhook). */
export interface ApiProject {
  title: string;
  description?: string | null;
  skills?: string[] | null;
  url?: string | null;
  publishedAt?: string | null;
  publishedTimestamp?: number | null;
  site?: string | null;
  categories?: string[] | null;
  usOnly?: boolean | null;
  ukOnly?: boolean | null;
  durationLabel?: string | null;
  engagementLabel?: string | null;
  experienceLevel?: string | null;
  jobType?: string | null;
  jobAttachmentsCount?: number | null;
  connectsPrice?: number | null;
  isFeatured?: boolean | null;
  isUpworkEnterpriseClient?: boolean | null;
  preferredQualifications?: Record<string, unknown> | null;
  clientQuestions?: string[] | null;
  budget?: { type?: string | null; amount?: string | null } | null;
  budgetRaw?: { type?: string | null; fixedAmount?: number | null; hourlyMin?: number | null; hourlyMax?: number | null } | null;
  clientHireRate?: number | null;
  clientDetails?: Record<string, any> | null;
  clientWorkHistory?: VollnaWorkHistoryItem[] | null;
}

interface ProjectsPage {
  data: ApiProject[];
  pagination?: { total?: number; limit?: number; is_last?: boolean; next_cursor?: number | null; latest_published_ts?: number | null };
  credits?: { remaining?: number; reset_date?: string; new_projects_consumed?: number; total_projects_returned?: number };
}

export interface FetchResult {
  projects: ApiProject[];
  pages: number;
  creditsUsed: number;
  creditsRemaining?: number;
  stoppedBy: "reached-since" | "last-page" | "max-jobs";
}

/**
 * Pages through a filter's jobs (newest first, as Vollna's feed shows them) until it reaches
 * jobs published before `sinceTs` (Unix seconds), the last page, or `maxJobs`.
 */
export async function fetchProjectsSince(filterId: number, sinceTs: number, maxJobs: number, pageSize = 20): Promise<FetchResult> {
  const out: ApiProject[] = [];
  let cursor: number | undefined;
  let pages = 0;
  let creditsUsed = 0;
  let creditsRemaining: number | undefined;
  for (;;) {
    const limit = Math.max(10, Math.min(100, Math.min(pageSize, maxJobs - out.length)));
    const page = await get<ProjectsPage>(`/filters/${filterId}/projects`, { limit, next_cursor: cursor });
    pages++;
    creditsUsed += page.credits?.new_projects_consumed ?? 0;
    creditsRemaining = page.credits?.remaining ?? creditsRemaining;
    const items = page.data ?? [];
    let reachedSince = false;
    for (const p of items) {
      const ts = p.publishedTimestamp ?? (p.publishedAt ? Math.floor(Date.parse(p.publishedAt) / 1000) : null);
      if (ts != null && ts < sinceTs) {
        reachedSince = true;
        continue;
      }
      out.push(p);
    }
    if (reachedSince) return { projects: out, pages, creditsUsed, creditsRemaining, stoppedBy: "reached-since" };
    const next = page.pagination?.next_cursor;
    if (!items.length || page.pagination?.is_last || next == null || next === cursor) {
      return { projects: out, pages, creditsUsed, creditsRemaining, stoppedBy: "last-page" };
    }
    if (out.length >= maxJobs) return { projects: out, pages, creditsUsed, creditsRemaining, stoppedBy: "max-jobs" };
    cursor = next;
  }
}

// ---------- API shape → webhook shape (what the rest of the app stores and analyzes) ----------

/** "103.5k" → 103500, "$1.2M" → 1200000, 250 → 250. */
export function parseShortMoney(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const m = String(v).replace(/[$,\s]/g, "").match(/^(\d+(?:\.\d+)?)([kmb])?\+?$/i);
  if (!m) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? "").toLowerCase() as "k" | "m" | "b"] ?? 1;
  return Math.round(Number(m[1]) * mult * 100) / 100;
}

let isoByName: Map<string, string> | null = null;
/** "United States" → "US" (for the row flag). The webhook sends the ISO code; the API only the name. */
export function countryIso(name: string): string | null {
  if (!isoByName) {
    isoByName = new Map();
    const dn = new Intl.DisplayNames(["en"], { type: "region" });
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        try {
          const n = dn.of(code);
          // Skip old/alias codes (UK → GB, SU → RU, ...): only the current code gets a flag image.
          if (n && n !== code && new Intl.Locale("und", { region: code }).region === code) isoByName.set(normName(n), code);
        } catch {
          /* not a region */
        }
      }
    // Names Upwork uses that differ from the standard English ones.
    for (const [n, c] of [
      ["united states of america", "US"], ["south korea", "KR"], ["turkey", "TR"], ["czech republic", "CZ"],
      ["hong kong", "HK"], ["macau", "MO"], ["macao", "MO"], ["palestine", "PS"], ["palestinian territories", "PS"],
      ["ivory coast", "CI"], ["cote d'ivoire", "CI"], ["myanmar", "MM"], ["macedonia", "MK"], ["swaziland", "SZ"],
      ["democratic republic of the congo", "CD"], ["republic of the congo", "CG"], ["congo", "CG"],
      ["united states virgin islands", "VI"], ["british virgin islands", "VG"], ["cape verde", "CV"],
      ["sao tome and principe", "ST"], ["curacao", "CW"], ["reunion", "RE"], ["saint barthelemy", "BL"],
    ] as const)
      isoByName.set(normName(n), c);
  }
  return isoByName.get(normName(name)) ?? null;
}

/** Loose country-name key: "Saint Vincent and the Grenadines" and "St. Vincent & Grenadines" match. */
function normName(n: string): string {
  return n
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // accents
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\./g, "")
    .replace(/\bsaint\b/g, "st")
    .replace(/\bthe\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toClientDetails(c: Record<string, any> | null | undefined, hireRate: number | null | undefined): VollnaClientDetails | null {
  if (!c) return null;
  const country =
    typeof c.country === "string"
      ? { name: c.country, iso_code2: countryIso(c.country) }
      : c.country && typeof c.country === "object"
        ? { name: c.country.name ?? null, iso_code2: c.country.iso_code2 ?? c.country.isoCode2 ?? null }
        : null;
  return {
    // Keys are left out by the API when empty or zero, so missing counts mean 0.
    payment_method_verified: c.paymentMethodVerified ?? null,
    phone_verified: c.phoneVerified ?? null,
    total_spent: parseShortMoney(c.totalSpent) ?? 0,
    total_hires: c.totalHires ?? 0,
    hire_rate: c.hireRate ?? hireRate ?? null,
    jobs_posted: c.jobsPosted ?? 0,
    jobs_open: c.jobsOpen ?? 0,
    jobs_active: c.jobsActive ?? 0,
    avg_hourly_rate_paid: c.avgHourlyRatePaid ?? null,
    total_hours_paid: c.totalHoursPaid ?? null,
    rating: c.rating ?? null,
    reviews: c.reviews ?? null,
    registered_at: c.registeredAt ?? null,
    country,
    city: c.city ?? null,
    country_timezone: c.countryTimezone ?? null,
    industry: c.industry ?? null,
    company_size: c.companySize ?? null,
    rank_level: c.rankLevel ?? null,
  } as VollnaClientDetails;
}

/** Converts an API job into the webhook's project shape, so it is stored and analyzed like any other job. */
export function toWebhookProject(p: ApiProject): VollnaProject | null {
  if (!p.url || !p.title) return null;
  const isEnterprise = p.isUpworkEnterpriseClient === true;
  const client = toClientDetails(p.clientDetails, p.clientHireRate);
  // Enterprise clients' spend is hidden: keep it empty rather than $0.
  if (client && isEnterprise && p.clientDetails?.totalSpent == null) client.total_spent = null;
  return {
    url: shortUpworkUrl(p.url),
    title: p.title,
    description: p.description ?? null,
    skills: (p.skills ?? []).join(", "),
    budget_type: p.budgetRaw?.type ?? null,
    budget: p.budget?.amount ?? null,
    budget_raw: p.budgetRaw ?? null,
    site: p.site ?? null,
    published: p.publishedAt ?? (p.publishedTimestamp ? new Date(p.publishedTimestamp * 1000).toISOString() : null),
    us_only: p.usOnly ?? null,
    uk_only: p.ukOnly ?? null,
    duration: p.durationLabel ?? null,
    engagement: p.engagementLabel ?? null,
    experience_level: p.experienceLevel ?? null,
    job_type: p.jobType ?? null,
    categories: p.categories ?? [],
    questions: p.clientQuestions ?? [],
    preferred_qualifications: p.preferredQualifications ?? null,
    connects_price: p.connectsPrice ?? null,
    job_attachments_count: p.jobAttachmentsCount ?? null,
    is_featured: p.isFeatured ?? null,
    is_upwork_enterprise_client: p.isUpworkEnterpriseClient ?? null,
    client_details: client,
    client_work_history: p.clientWorkHistory ?? null,
    source: "vollna-api-sync",
  };
}
