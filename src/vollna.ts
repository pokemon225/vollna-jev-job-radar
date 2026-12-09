// Shape of Vollna's "new jobs" webhook (https://www.vollna.com/docs/notifications/webhooks.md).
// One POST per alert; all new matching jobs are in `projects`.

export interface VollnaClientDetails {
  rank?: string | null;
  payment_method_verified?: boolean | null;
  phone_verified?: boolean | null;
  total_spent?: number | string | null;
  total_hires?: number | null;
  hire_rate?: number | null; // 0..1
  jobs_posted?: number | null;
  jobs_open?: number | null;
  jobs_active?: number | null;
  avg_hourly_rate_paid?: number | string | null;
  total_hours_paid?: number | null;
  rating?: number | null;
  reviews?: number | null;
  registered_at?: string | null;
  country?: { name?: string | null; iso_code2?: string | null } | null;
  city?: string | null;
  country_timezone?: string | null;
  industry?: string | null;
  company_size?: string | null;
}

export interface VollnaProject {
  url: string;
  title: string;
  is_upwork_enterprise_client?: boolean | null; // Upwork Enterprise: spend is often hidden
  description?: string | null;
  skills?: string | null; // comma-separated
  budget_type?: "hourly" | "fixed" | "no" | string | null;
  budget?: string | null;
  budget_raw?: {
    type?: string | null;
    fixedAmount?: number | null;
    hourlyMin?: number | null;
    hourlyMax?: number | null;
  } | null;
  site?: string | null;
  published?: string | null;
  duration?: string | null;
  engagement?: string | null;
  experience_level?: string | null;
  job_type?: string | null;
  categories?: string[] | null;
  questions?: string[] | null;
  connects_price?: number | null;
  preferred_qualifications?: Record<string, unknown> | null;
  client_details?: VollnaClientDetails | null;
  client_work_history?: VollnaWorkHistoryItem[] | null;
  [key: string]: unknown;
}

export interface VollnaWorkHistoryItem {
  job_info?: { uid?: string | null; title?: string | null; type?: string | null; url?: string | null } | null;
  status?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  total_hours?: number | null;
  total_charge?: number | null;
  contractor_name?: string | null;
  rate?: { amount?: number | null } | null;
  feedback?: { score?: number | null; comment?: string | null } | null;
  feedback_to_client?: { score?: number | null; comment?: string | null } | null;
}

/**
 * Vollna's `url` is a tracking redirect (vollna.com/go?...&url=<double-encoded upwork url>).
 * Returns the real job URL, e.g. https://www.upwork.com/jobs/~022128113665716246135,
 * or the input unchanged if it is not a Vollna redirect.
 */
export function canonicalJobUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!/vollna\.com$/i.test(u.hostname)) return shortUpworkUrl(url);
    let target = u.searchParams.get("url");
    if (!target) return url;
    for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(target); i++) target = decodeURIComponent(target);
    return shortUpworkUrl(new URL(target).toString());
  } catch {
    return url;
  }
}

/** Upwork job URL reduced to https://www.upwork.com/jobs/~ID (drops title slugs and query strings). */
export function shortUpworkUrl(url: string): string {
  if (!/upwork\.com/i.test(url)) return url;
  const m = url.match(/~0[0-9a-z]{8,}/i);
  return m ? `https://www.upwork.com/jobs/${m[0]}` : url;
}

export interface VollnaWebhookPayload {
  total?: number;
  results_url?: string;
  filter?: { id?: number | string; name?: string; url?: string } | null;
  projects?: VollnaProject[];
}

export function parseSkills(skills: string | null | undefined): string[] {
  if (!skills) return [];
  return skills
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isValidProject(p: unknown): p is VollnaProject {
  return (
    typeof p === "object" &&
    p !== null &&
    typeof (p as VollnaProject).url === "string" &&
    typeof (p as VollnaProject).title === "string"
  );
}
