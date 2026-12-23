/**
 * The question box's one call.
 *
 * Separate from `remote.ts` because it is a different kind of thing: that
 * module reads a static artefact off a CDN and could be a plain `fetch` in a
 * component. This one is authenticated, metered, and costs money per press, so
 * the access token and the failure modes are worth keeping in one place.
 *
 * Absent configuration is a supported state, the same as it is for Supabase:
 * with no API URL the box is simply not offered rather than offered and broken.
 */

import { supabase } from './supabase';

const BASE_URL = import.meta.env.VITE_MCFINEX_API;

export const askConfigured = Boolean(BASE_URL);

export interface Answer {
  answer: string;
  /** Which NSE tools the model actually called, in the order it called them. */
  tools: string[];
}

/** Thrown with a message already fit to show a reader. */
export class AskError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'AskError';
  }
}

/**
 * @param company Which page the question came from, e.g. "BSE Ltd (BSE)".
 *   Sent so an unqualified question -- "corporate actions in the last 5 years"
 *   -- has a subject, instead of coming back as "which company?".
 */
export async function ask(question: string, company?: string): Promise<Answer> {
  if (!BASE_URL) throw new AskError('The question box is not configured.', 0);
  if (!supabase) throw new AskError('Sign in to ask a question.', 401);

  // The access token, not the anon key. The worker verifies it against Supabase
  // and then makes the quota insert *as this user*, so the row-level security
  // policy is what counts the questions -- see web/supabase/qa.sql.
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new AskError('Sign in to ask a question.', 401);

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}/ask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ question, company }),
    });
  } catch {
    // A network failure and a 502 read the same to someone waiting, but only
    // one of them is worth retrying immediately.
    throw new AskError('Could not reach the question service.', 0);
  }

  const body = (await response.json().catch(() => ({}))) as Partial<Answer> & { error?: string };
  if (!response.ok) {
    throw new AskError(body.error ?? `The question failed (${response.status}).`, response.status);
  }
  return { answer: body.answer ?? '', tools: body.tools ?? [] };
}

/** How a tool name reads to someone who has never seen the NSE tool list. */
const TOOL_LABELS: Record<string, string> = {
  get_corporate_actions: 'corporate actions',
  get_index_valuation: 'index valuation',
  moving_average: 'moving average',
  get_52_week_high_low: '52-week high/low',
  get_volume_analysis: 'volume analysis',
  get_volatility: 'volatility',
  get_price_performance: 'price performance',
  get_stock_vs_index: 'stock vs index',
  get_market_breadth: 'market breadth',
  get_market_mood: 'market mood',
  nse_lookup_symbol: 'symbol lookup',
  search_symbols: 'symbol search',
};

export const labelFor = (tool: string) => TOOL_LABELS[tool] ?? tool;
