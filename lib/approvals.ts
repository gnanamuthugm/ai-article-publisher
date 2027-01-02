/**
 * Publish-approval gate helpers (server-side only).
 *
 * A Twilio voice call asks for an exact spoken phrase before today's article is
 * published to LinkedIn (and then Instagram). State is stored in the Supabase
 * `publish_approvals` table (RLS on, service-role only — see
 * PUBLISH_APPROVALS_SETUP.md).
 *
 * Flow:
 *   approval-call.yml (GitHub Actions cron) -> POST /api/cron/publish-call
 *     -> creates/updates today's row, places Twilio call
 *   Twilio -> /api/twilio/voice (TwiML prompt + <Gather input="speech">)
 *   Twilio -> /api/twilio/collect (signature check -> phrase match -> update row)
 *     -> approved => GitHub repository_dispatch event `publish-approved`
 *   publish-approved.yml -> verify row is approved for TODAY -> LinkedIn -> Instagram
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isLinkedInDay } from './publish-schedule';

export const MAX_CALL_ATTEMPTS = 3;
/** Minimum gap between two calls for the same date (guards overlapping cron runs). */
export const CALL_COOLDOWN_MS = 8 * 60 * 1000;
export const DEFAULT_APPROVAL_PHRASE = 'publish article now';
export const GITHUB_DISPATCH_EVENT = 'publish-approved';

export type ApprovalStatus = 'pending' | 'calling' | 'approved' | 'rejected' | 'expired';

export interface PublishApprovalRow {
  id: number;
  date: string;
  status: ApprovalStatus;
  attempts: number;
  call_sids: string[] | null;
  approved_at: string | null;
  matched_phrase: string | null;
  last_call_at: string | null;
  last_error: string | null;
  dispatched_at: string | null;
  is_test: boolean;
  created_at: string | null;
  updated_at: string | null;
}

export const APPROVAL_COLUMNS =
  'id, date, status, attempts, call_sids, approved_at, matched_phrase, last_call_at, last_error, dispatched_at, is_test, created_at, updated_at';

function cleanEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  if (!value) return null;
  if (/^(your-|placeholder|xxx)/i.test(value)) return null;
  return value;
}

/** Today's date in IST as YYYY-MM-DD (same helper the publish scripts use). */
export function getISTDate(now: Date = new Date()): string {
  return new Date(now.getTime() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
}

/** True on LinkedIn publish days: every 4 days, anchored on 2027-01-01 IST. */
export function isLinkedInDayIST(date: string): boolean {
  return isLinkedInDay(date);
}

export function getApprovalPhrase(): string {
  return cleanEnv('APPROVAL_PHRASE') || DEFAULT_APPROVAL_PHRASE;
}

/** Lowercase, strip punctuation, collapse whitespace. */
export function normalizeSpeech(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const CANCEL_PHRASES = new Set(['cancel', 'cancel it', 'reject', 'reject it']);

/**
 * Explicit negative / cancel intent. Checked BEFORE approval matching so a
 * phrase like "don't publish article now" can never approve.
 */
const NEGATION_RE =
  /\b(don'?t|do not|dont|not|never|cannot|can'?t|stop|no|reject|cancel|abort|wait|hold on|no need)\b/i;

/** Polite / conversational filler words ignored around the approval phrase. */
const FILLER_TOKENS = new Set([
  'please', 'pls', 'yes', 'yeah', 'yep', 'ok', 'okay', 'sure', 'go', 'ahead',
  'and', 'can', 'could', 'would', 'will', 'you', 'u', 'just', 'kindly',
  'hello', 'hey', 'hi', 'so', 'right',
]);

/** Optional words that may be added/omitted anywhere in the approval phrase. */
const OPTIONAL_TOKENS = new Set(['the', 'a', 'an', 'now']);

function coreTokens(text: string, stripFillers: boolean): string {
  const tokens = normalizeSpeech(text).split(' ').filter(Boolean);
  return tokens
    .filter((token) => !OPTIONAL_TOKENS.has(token))
    .filter((token) => !(stripFillers && FILLER_TOKENS.has(token)))
    .join(' ');
}

/**
 * Speech decision (phrase only):
 *  - approval phrase (exact, or natural variants like "please publish the
 *    article now") with no negating words -> 'approved'
 *  - "cancel" / "reject" variants or explicit negation ("don't publish...") -> 'rejected'
 *  - anything else (or empty) -> null (reprompt)
 */
export function classifySpeech(speech: string): 'approved' | 'rejected' | null {
  const raw = String(speech || '').toLowerCase().trim();
  const text = normalizeSpeech(speech);
  if (!text) return null;

  // Never approve anything containing a negative/cancel word.
  if (NEGATION_RE.test(raw)) return 'rejected';

  const bareSpeech = normalizeSpeech(text);
  if (CANCEL_PHRASES.has(bareSpeech)) return 'rejected';
  const speechCoreForCancel = text
    .split(' ')
    .filter((token) => !FILLER_TOKENS.has(token))
    .join(' ');
  if (CANCEL_PHRASES.has(speechCoreForCancel)) return 'rejected';

  const phrase = normalizeSpeech(getApprovalPhrase());
  if (!phrase) return null;

  // Exact phrase always works (even for custom APPROVAL_PHRASE values).
  if (text === phrase) return 'approved';

  // Natural variants: ignore polite fillers + optional "the"/"now".
  const phraseCore = coreTokens(phrase, false);
  const speechCore = coreTokens(text, true);
  if (phraseCore && speechCore === phraseCore) return 'approved';

  return null;
}

/** Speech-recognition hints: the phrase plus common natural variants. */
export function getApprovalHints(): string {
  const phrase = normalizeSpeech(getApprovalPhrase());
  const variants = new Set<string>([phrase]);
  const core = coreTokens(phrase, false);
  if (core) {
    const words = core.split(' ');
    const last = words[words.length - 1];
    variants.add(`${phrase} please`);
    variants.add(`please ${phrase}`);
    variants.add(`publish the article now`);
    variants.add(`publish the article`);
    variants.add(`publish article`);
    variants.add(`yes ${phrase}`);
    variants.add(`go ahead and ${phrase}`);
    if (last !== 'article') variants.add(core);
  }
  return [...variants].filter(Boolean).join(', ') + ', cancel';
}

function getSupabaseAdmin(): SupabaseClient | null {
  const url = cleanEnv('NEXT_PUBLIC_SUPABASE_URL');
  const serviceKey = cleanEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function requireSupabase(): SupabaseClient {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error(
      'Approval store is not configured. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.'
    );
  }
  return supabase;
}

export async function getApprovalByDate(date: string): Promise<PublishApprovalRow | null> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('publish_approvals')
    .select(APPROVAL_COLUMNS)
    .eq('date', date)
    .maybeSingle();
  if (error) {
    throw new Error(
      `Failed to read publish_approvals: ${error.message}. Run the SQL in PUBLISH_APPROVALS_SETUP.md.`
    );
  }
  return (data as PublishApprovalRow | null) ?? null;
}

export async function getApprovalById(id: number): Promise<PublishApprovalRow | null> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('publish_approvals')
    .select(APPROVAL_COLUMNS)
    .eq('id', id)
    .maybeSingle();
  if (error) {
    throw new Error(`Failed to read publish_approvals: ${error.message}`);
  }
  return (data as PublishApprovalRow | null) ?? null;
}

export async function createApproval(params: {
  date: string;
  isTest: boolean;
}): Promise<PublishApprovalRow> {
  const supabase = requireSupabase();
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from('publish_approvals')
    .insert({
      date: params.date,
      status: 'pending',
      attempts: 0,
      call_sids: [],
      is_test: params.isTest,
      created_at: now,
      updated_at: now,
    })
    .select(APPROVAL_COLUMNS)
    .single();

  if (error) {
    // Unique violation (another run created today's row first) -> fetch it.
    if (error.code === '23505') {
      const existing = await getApprovalByDate(params.date);
      if (existing) return existing;
    }
    throw new Error(
      `Failed to create publish_approvals row: ${error.message}. Run the SQL in PUBLISH_APPROVALS_SETUP.md.`
    );
  }
  return data as PublishApprovalRow;
}

export async function updateApproval(
  id: number,
  patch: Partial<Omit<PublishApprovalRow, 'id' | 'date' | 'created_at'>>
): Promise<PublishApprovalRow> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('publish_approvals')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select(APPROVAL_COLUMNS)
    .single();
  if (error) {
    throw new Error(`Failed to update publish_approvals row ${id}: ${error.message}`);
  }
  return data as PublishApprovalRow;
}

/** Housekeeping: mark stale pending/calling rows from earlier dates as expired. */
export async function expireStaleApprovals(todayIST: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;
  const { error } = await supabase
    .from('publish_approvals')
    .update({ status: 'expired', updated_at: new Date().toISOString() })
    .lt('date', todayIST)
    .in('status', ['pending', 'calling']);
  if (error) {
    console.warn('expireStaleApprovals skipped:', error.message);
  }
}

/** Fetch a JSON file from the repo's main branch (works because the repo is public). */
export async function fetchRepoJson<T>(repoPath: string): Promise<T> {
  const repo = cleanEnv('GITHUB_REPO');
  if (!repo) throw new Error('GITHUB_REPO is not configured.');
  const url = `https://raw.githubusercontent.com/${repo}/main/${repoPath}?t=${Date.now()}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Cache-Control': 'no-cache',
  };
  const token = cleanEnv('GITHUB_DISPATCH_TOKEN');
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, { headers, cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${repoPath} from GitHub (HTTP ${response.status})`);
  }
  return (await response.json()) as T;
}

export interface EligibilityResult {
  eligible: boolean;
  reason: 'eligible' | 'no_article_today' | 'already_posted';
  articleTitle?: string;
}

/**
 * A real approval call is placed only when:
 *  - today's (IST) article exists in data/articles.json, and
 *  - today's LinkedIn post is not already logged in data/linkedin-posts.json.
 */
export async function evaluateEligibility(date: string): Promise<EligibilityResult> {
  const articles = await fetchRepoJson<Array<{ date?: string; title?: string }>>('data/articles.json');
  const todaysArticle = Array.isArray(articles)
    ? articles.find((article) => article && article.date === date)
    : undefined;
  if (!todaysArticle) {
    return { eligible: false, reason: 'no_article_today' };
  }
  const linkedinLog = await fetchRepoJson<Array<{ date?: string }>>('data/linkedin-posts.json');
  if (Array.isArray(linkedinLog) && linkedinLog.some((post) => post && post.date === date)) {
    return { eligible: false, reason: 'already_posted' };
  }
  return { eligible: true, reason: 'eligible', articleTitle: todaysArticle.title };
}

/** Trigger any GitHub Actions workflow wired to `on: repository_dispatch`. */
export async function dispatchRepositoryEvent(
  eventType: string,
  clientPayload: Record<string, unknown> = {}
): Promise<void> {
  const token = cleanEnv('GITHUB_DISPATCH_TOKEN');
  const repo = cleanEnv('GITHUB_REPO');
  if (!token || !repo) {
    throw new Error('GitHub dispatch is not configured (GITHUB_DISPATCH_TOKEN / GITHUB_REPO).');
  }
  const response = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'ai-article-publisher',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({
      event_type: eventType,
      client_payload: clientPayload,
    }),
    cache: 'no-store',
  });

  if (response.status !== 204 && !response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(
      `GitHub repository_dispatch failed (HTTP ${response.status}): ${detail.slice(0, 200)}`
    );
  }
}

/** Trigger the GitHub Actions workflow that publishes the approved article. */
export async function dispatchPublishApproved(params: {
  date: string;
  approvalId: number;
  isTest: boolean;
}): Promise<void> {
  await dispatchRepositoryEvent(GITHUB_DISPATCH_EVENT, {
    date: params.date,
    approval_id: params.approvalId,
    test: params.isTest,
  });
}
