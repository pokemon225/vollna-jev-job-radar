// TypeSafe AI "System One" client for the Jev model.
// Docs: https://docs.typesafe.ai/introduction/quickstart.md
// POST {base}/v1/systemone  { model, state, questions } -> { model, answers, usage }
import { config } from "./config.js";
import type { VollnaProject } from "./vollna.js";
import { parseSkills } from "./vollna.js";

// ---- Raw API types ---------------------------------------------------------

type ChoiceQ = { type: "choice"; instructions?: string; criteria: Record<string, string | null> };
type ScoreQ = { type: "score"; instructions?: string; criteria: string[] };
type NoulQ = { type: "noul"; instructions?: string };
type Question = ChoiceQ | ScoreQ | NoulQ;

type ChoiceA = { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> };
type ScoreA = {
  type: "score";
  score: number;
  confidence: number;
  legend: Record<string, string>;
  probabilities: Record<string, number>;
};
type NoulA = { type: "noul"; noul: number };
type Answer = ChoiceA | ScoreA | NoulA;

interface SystemOneResponse {
  model: string;
  answers: Record<string, Answer>;
  usage?: { input_tokens: number; output_tokens: number };
}

export class JevError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export async function systemOne(state: unknown, questions: Record<string, Question>): Promise<SystemOneResponse> {
  const res = await fetch(`${config.typesafe.baseUrl}/v1/systemone`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.typesafe.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: config.typesafe.model, state, questions }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const retryable = res.status === 429 || res.status === 529 || res.status >= 500;
    throw new JevError(`Jev HTTP ${res.status}: ${body.slice(0, 500)}`, res.status, retryable);
  }
  return (await res.json()) as SystemOneResponse;
}

// ---- Job analysis definition ----------------------------------------------

export const CATEGORIES: Record<string, string> = {
  web_frontend: "Frontend web UI work: React, Vue, Angular, HTML/CSS, landing pages",
  web_fullstack: "Backend or full-stack web apps and APIs: Node, Python, PHP, Ruby, Java, .NET, databases",
  mobile: "Mobile apps: iOS, Android, Flutter, React Native",
  ai_ml: "AI / machine learning / LLM apps, chatbots, computer vision, model training",
  data: "Data engineering, analytics, ETL, dashboards, BI, SQL",
  devops_cloud: "DevOps, cloud infrastructure, CI/CD, Docker, Kubernetes, servers",
  automation_scraping: "Scripts, bots, web scraping, workflow automation (Zapier, n8n, Make), integrations",
  crm: "CRM setup, configuration, customization, automation, integration or migration (Salesforce, HubSpot, GoHighLevel, Zoho, Pipedrive, Dynamics)",
  cms_ecommerce: "WordPress, Shopify, Webflow, Wix or other CMS / e-commerce site work",
  blockchain: "Blockchain, smart contracts, Web3, crypto",
  desktop_embedded: "Desktop apps, games, embedded / firmware, systems programming",
  qa_testing: "QA, testing, test automation",
  other_software: "Other software work not covered above",
  not_software: "Not a software development job (design-only, writing, marketing, admin, sales, etc.)",
};

const COMPLEXITY = [
  "Trivial: a few hours of work",
  "Small: a few days",
  "Medium: one to four weeks",
  "Large: one to three months",
  "Very large: more than three months or an ongoing team effort",
];
const CLARITY = [
  "Vague: unclear what needs to be built",
  "Partial: general goal stated but key details missing",
  "Clear: scope and requirements are understandable",
  "Very clear: detailed requirements, deliverables or acceptance criteria",
];
const CLIENT_QUALITY = [
  "Risky: unverified payment, no history, or poor reviews",
  "Unproven: new client with little or no hiring history",
  "Decent: verified payment and some successful hires",
  "Strong: verified, substantial spend, high hire rate and good reviews",
];
const BUDGET_FIT = [
  "Very low: unrealistically low for the described scope",
  "Low: below market for the scope",
  "Fair: reasonable for the scope",
  "Generous: above market for the scope",
];

const QUESTIONS: Record<string, Question> = {
  is_software: {
    type: "noul",
    instructions:
      "Is this job primarily software or technical systems work? Count as YES: writing, fixing, designing or deploying code, apps, websites, scripts, data or ML pipelines, or infrastructure; and CRM setup, configuration, customization, automation, integration or migration (e.g. Salesforce, HubSpot, GoHighLevel, Zoho, Pipedrive, Dynamics), including workflows, pipelines, custom fields, API/Zapier integrations. Count as NO: jobs that only use a CRM for data entry, sales, lead generation, calling or admin tasks without building or configuring it.",
  },
  category: {
    type: "choice",
    instructions: "Which category best describes the software work in this job?",
    criteria: CATEGORIES,
  },
  complexity: {
    type: "score",
    instructions: "How large is the scope of work described in this job?",
    criteria: COMPLEXITY,
  },
  clarity: {
    type: "score",
    instructions: "How clearly does the job description define what needs to be delivered?",
    criteria: CLARITY,
  },
  client_quality: {
    type: "score",
    instructions:
      "Based on the client details (payment verification, total spent, hires, hire rate, rating, reviews, account age), how trustworthy and experienced is this client?",
    criteria: CLIENT_QUALITY,
  },
  budget_fit: {
    type: "score",
    instructions: "Considering the budget and the described scope, how reasonable is the budget?",
    criteria: BUDGET_FIT,
  },
  red_flags: {
    type: "noul",
    instructions:
      "Does this posting show scam or red-flag signals, such as asking to move off-platform, requesting upfront payment, unpaid test work, sharing credentials, or a suspiciously high pay for trivial work?",
  },
};

export interface ScoreResult {
  /** 0..100 */
  percent: number;
  label: string;
  confidence: number;
}

export interface JobAnalysis {
  model: string;
  isSoftware: number; // probability 0..1
  category: { value: string; label: string; confidence: number; probabilities: Record<string, number> };
  complexity: ScoreResult;
  clarity: ScoreResult;
  clientQuality: ScoreResult;
  budgetFit: ScoreResult;
  redFlags: number; // probability 0..1
  usage?: { input_tokens: number; output_tokens: number };
}

/** What Jev sees about the job: the fields that matter, without tracking URLs or noise. */
export function buildState(p: VollnaProject) {
  const c = p.client_details ?? {};
  return {
    title: p.title,
    description: p.description ?? "",
    skills: parseSkills(p.skills),
    categories: p.categories ?? [],
    budget_type: p.budget_type ?? null,
    budget: p.budget ?? null,
    budget_raw: p.budget_raw ?? null,
    experience_level: p.experience_level ?? null,
    duration: p.duration ?? null,
    engagement: p.engagement ?? null,
    screening_questions: p.questions ?? [],
    preferred_qualifications: p.preferred_qualifications ?? null,
    client_recent_hires: (p.client_work_history ?? []).slice(0, 10).map((h) => ({
      job: h.job_info?.title ?? null,
      type: h.job_info?.type ?? null,
      hours: h.total_hours ?? null,
      paid: h.total_charge ?? null,
      hourly_rate: h.rate?.amount ?? null,
      freelancer_rating_of_client: h.feedback_to_client?.score ?? null,
      client_rating_of_freelancer: h.feedback?.score ?? null,
    })),
    client: {
      payment_method_verified: c.payment_method_verified ?? null,
      phone_verified: c.phone_verified ?? null,
      total_spent: c.total_spent ?? null,
      total_hires: c.total_hires ?? null,
      hire_rate: c.hire_rate ?? null,
      jobs_posted: c.jobs_posted ?? null,
      jobs_open: c.jobs_open ?? null,
      total_hours_paid: c.total_hours_paid ?? null,
      avg_hourly_rate_paid: c.avg_hourly_rate_paid ?? null,
      rating: c.rating ?? null,
      reviews: c.reviews ?? null,
      registered_at: c.registered_at ?? null,
      country: c.country?.name ?? null,
      company_size: c.company_size ?? null,
      industry: c.industry ?? null,
    },
  };
}

function toScore(a: Answer | undefined, levels: string[]): ScoreResult {
  if (!a || a.type !== "score") throw new Error("Missing score answer from Jev");
  const max = levels.length - 1;
  const idx = Math.min(max, Math.max(0, Math.round(a.score)));
  return {
    percent: Math.round((a.score / max) * 100),
    label: a.legend?.[String(idx)] ?? levels[idx],
    confidence: a.confidence,
  };
}

function toNoul(a: Answer | undefined): number {
  if (!a || a.type !== "noul") throw new Error("Missing noul answer from Jev");
  return a.noul;
}

export async function analyzeJob(p: VollnaProject): Promise<JobAnalysis> {
  const res = await systemOne(buildState(p), QUESTIONS);
  const a = res.answers;
  const cat = a.category;
  if (!cat || cat.type !== "choice") throw new Error("Missing category answer from Jev");
  return {
    model: res.model,
    isSoftware: toNoul(a.is_software),
    category: {
      value: cat.choice,
      label: CATEGORIES[cat.choice] ?? cat.choice,
      confidence: cat.confidence,
      probabilities: cat.probabilities,
    },
    complexity: toScore(a.complexity, COMPLEXITY),
    clarity: toScore(a.clarity, CLARITY),
    clientQuality: toScore(a.client_quality, CLIENT_QUALITY),
    budgetFit: toScore(a.budget_fit, BUDGET_FIT),
    redFlags: toNoul(a.red_flags),
    usage: res.usage,
  };
}
