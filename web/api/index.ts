/**
 * The one piece of this project that runs on a server.
 *
 * Everything else is static: the screen is published as JSON to a CDN and the
 * browser does the rest. This exists because the question box cannot be --
 * answering "has Reliance had a bonus?" means calling Claude with NSE's MCP
 * server attached, and that needs an API key, which cannot live in a bundle
 * that anyone can read.
 *
 * Deployed as its own Worker rather than as a `main` on the static one. That
 * project sets `not_found_handling: "single-page-application"`, so an unmatched
 * path serves index.html with a 200 -- exactly what makes /company/ADVANIHOTR
 * survive a refresh, and exactly what would swallow /ask. Keeping the two apart
 * means the deployment that serves the site cannot be broken by a change here.
 *
 * Scope is deliberately narrow. The model is given the signals the screen does
 * not carry -- corporate actions, moving averages, index valuation -- and told
 * that price, P/E and upside are already on the page. Asking it for a closing
 * price would route an LLM call at NSE's MCP server to fetch a number out of
 * the same bhavcopy the nightly job already downloads, and would then be free
 * to disagree with the figure printed two inches away.
 */

import Anthropic from '@anthropic-ai/sdk';

export interface Env {
  ANTHROPIC_API_KEY: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  /** Comma-separated. The deployed site, and localhost while developing. */
  ALLOWED_ORIGINS: string;
}

const MCP_SERVER = 'https://mcp.nseindia.in/bhavcopy/cm/mcp';
const MCP_NAME = 'nse-bhavcopy';

/**
 * The tools this box is allowed to reach, and nothing else.
 *
 * The server offers 43. Most are excluded because the app already has the
 * answer: `get_ltp_by_date`, `get_bulk_quote` and `get_stock_history` read the
 * same official bhavcopy files that `sources/nse.py` downloads every night, so
 * routing those through a model would be slower, cost money, and introduce a
 * second number for the same fact. `force_gc` and `get_cache_status` are the
 * server's own operations endpoints, exposed unauthenticated, and have no
 * business in a user-facing feature.
 *
 * Symbol lookup is on the list because without it the model cannot turn
 * "Mufti" into a ticker, and every other tool takes a symbol.
 */
const ALLOWED_TOOLS = [
  'get_corporate_actions',
  'get_index_valuation',
  'moving_average',
  'get_52_week_high_low',
  'get_volume_analysis',
  'get_volatility',
  'get_price_performance',
  'get_stock_vs_index',
  'get_market_breadth',
  'get_market_mood',
  'nse_lookup_symbol',
  'search_symbols',
];

const SYSTEM = `You answer questions about NSE-listed Indian companies using the
NSE MCP tools attached to this request.

The reader is looking at one company's page, named in the user turn. When a
question does not say which company it is about -- "corporate actions in the
last 5 years", "is it above its 200-day average" -- it means that one. Never
ask which company; you have been told. Only ask if the question names a
different company you cannot resolve.

What you are for: corporate actions (splits, bonuses, dividends and their
ex-dates and adjustment factors), moving averages, 52-week high and low,
volume and volatility analysis, price performance against an index, index
valuation (Nifty P/E and P/B), and overall market breadth.

What you are not for: the current price, market capitalisation, P/E, price to
book, ROCE, promoter holding, modelled upside, screening verdicts and signal
counts. Those are already published on the page the reader is looking at. If
asked for one, say it is on the page rather than fetching it -- you would be
reading it out of the same exchange bhavcopy the site already downloads nightly,
and your number could disagree with the one displayed.

Answer in two or three short paragraphs, or a small table when the data is a
list of dated events. Give the figures and the dates. Do not pad with caveats
the data does not warrant.

Formatting. The page renders a deliberately small subset of Markdown, so use
only these and nothing else:
- paragraphs separated by a blank line
- "- " bullets
- **bold** for emphasis
- pipe tables, with a header row and a |---|---| separator row
Do not use headings, numbered lists, links, images, blockquotes or code
fences. Anything outside that list reaches the reader as literal punctuation.

Two things to be honest about when they come up:
- A bonus or split carries an adjustment factor, so unadjusted prices before
  the ex-date are not comparable. Say so when you report one.
- A demerger carries no adjustment factor at all. Returns spanning one are
  distorted in a way no single number corrects, so flag it rather than implying
  the history is clean.

You are not a financial adviser and this is not advice. Do not recommend buying
or selling. If a question asks what someone should do, answer the factual part
and leave the decision alone.`;

function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  const allowed = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim());
  // Echoing an arbitrary Origin back is how a credentialed endpoint becomes
  // readable by any site that asks. Only reflect one we actually listed.
  const ok = origin && allowed.includes(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : allowed[0] ?? '',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'content-type': 'application/json' },
  });
}

/**
 * The caller's Supabase user id.
 *
 * Returns `null` for a token Supabase rejects and throws for anything else, so
 * the caller can tell "not signed in" from "the auth service is unreachable".
 * Collapsing the two would report an outage as a login prompt.
 */
async function userFor(token: string, env: Env): Promise<string | null> {
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${token}`, apikey: env.SUPABASE_ANON_KEY },
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error(`auth check failed (${response.status})`);
  const user = (await response.json()) as { id?: string };
  return user.id ?? null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request.headers.get('Origin'), env);
    try {
      return await handle(request, env, cors);
    } catch (error) {
      // The reason this exists: an uncaught throw anywhere below becomes a
      // Cloudflare 500 carrying no CORS headers. The browser cannot read such a
      // response, so `fetch` rejects and the reader is told the service is
      // unreachable -- which is both wrong and unactionable, and is exactly
      // what the first real question produced. Any failure now comes back as
      // readable JSON on the right origin.
      const detail = error instanceof Error ? error.message : String(error);
      return json({ error: `Unexpected failure: ${detail}` }, 500, cors);
    }
  },
};

async function handle(
  request: Request,
  env: Env,
  cors: Record<string, string>,
): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') {
      return json({ error: 'POST a question to this endpoint.' }, 405, cors);
    }

    const auth = request.headers.get('Authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) {
      return json({ error: 'Sign in to ask a question.' }, 401, cors);
    }

    // Every outbound call is wrapped from here down. An uncaught throw returns
    // a bare 500 with no CORS headers, which the browser reports as a
    // cross-origin failure -- so a Supabase outage would read to the user as a
    // misconfigured endpoint rather than as a service being down.
    let userId: string | null;
    try {
      userId = await userFor(token, env);
    } catch {
      return json({ error: 'Could not verify your session. Try again shortly.' }, 503, cors);
    }
    if (!userId) {
      return json({ error: 'That session has expired. Sign in again.' }, 401, cors);
    }

    let question = '';
    let company = '';
    try {
      const body = (await request.json()) as { question?: unknown; company?: unknown };
      question = typeof body.question === 'string' ? body.question.trim() : '';
      // Which page the question was asked from. Without it "corporate actions
      // in the last 5 years" has no subject and the model asks which company,
      // which is a question the page can already answer.
      company = typeof body.company === 'string' ? body.company.trim().slice(0, 120) : '';
    } catch {
      return json({ error: 'Expected a JSON body.' }, 400, cors);
    }
    // Validated here because this is the system boundary. A 2,000-character
    // ceiling is far more than any real question and far less than a prompt
    // someone is trying to smuggle in.
    if (question.length < 3 || question.length > 2000) {
      return json({ error: 'Ask a question between 3 and 2000 characters.' }, 400, cors);
    }

    // Claim a slot *before* spending anything. The insert is made with the
    // caller's own token, so the row-level security policy in supabase/qa.sql
    // is what enforces the daily cap -- not this code. A rejection here is
    // almost always the quota; the policy is the only thing that can refuse it.
    let claim: Response;
    try {
      claim = await fetch(`${env.SUPABASE_URL}/rest/v1/qa_request`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: env.SUPABASE_ANON_KEY,
          'content-type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({ user_id: userId, question }),
      });
    } catch {
      return json({ error: 'Could not reach the quota service. Try again shortly.' }, 503, cors);
    }
    if (!claim.ok) {
      const detail = await claim.text();
      // 42501 is "new row violates row-level security policy" -- here, out of
      // questions. Anything else is a real fault and should not be dressed up
      // as a quota message.
      if (claim.status === 403 || detail.includes('42501')) {
        return json(
          { error: "That's ten questions in 24 hours. The limit resets as they age out." },
          429,
          cors,
        );
      }
      return json({ error: 'Could not record the question.' }, 502, cors);
    }
    // `return=representation` gives the inserted row back, but only because
    // qa_request_select lets its author read it. If that policy ever changes
    // this is an empty array, and `row.id` below would throw -- so the id is
    // optional from here on rather than assumed.
    const [row] = (await claim.json().catch(() => [])) as { id?: string }[];

    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

    let answer = '';
    let used: string[] = [];
    try {
      const message = await client.beta.messages.create({
        // Sonnet 5 rather than Opus, by choice: these are short, scoped
        // lookups -- resolve a symbol, call one tool, report the dates -- and
        // every question is paid for by whoever runs the site.
        model: 'claude-sonnet-5',
        max_tokens: 4096,
        betas: ['mcp-client-2025-11-20'],
        system: SYSTEM,
        thinking: { type: 'adaptive' },
        // Not the default `high`. These are short, scoped lookups -- resolve a
        // symbol, call one tool, report the dates -- and every level of effort
        // here is paid per question by whoever is running the site.
        output_config: { effort: 'medium' },
        mcp_servers: [{ type: 'url', url: MCP_SERVER, name: MCP_NAME }],
        tools: [
          {
            type: 'mcp_toolset',
            mcp_server_name: MCP_NAME,
            // Allowlist: everything off, then the gap-filling tools back on.
            // `configs` is keyed by tool name, not a list of {name, ...} -- an
            // array type-checks as neither and would quietly allowlist nothing,
            // leaving all 43 tools enabled.
            default_config: { enabled: false },
            configs: Object.fromEntries(
              ALLOWED_TOOLS.map((name) => [name, { enabled: true }]),
            ),
          },
        ],
        messages: [
          {
            role: 'user',
            content: company
              ? `The reader is on the page for ${company}.\n\n${question}`
              : question,
          },
        ],
      });

      // Guard before reading content: a refusal has no text block, and so does
      // a turn that ended on max_tokens mid-thinking.
      for (const block of message.content) {
        if (block.type === 'text') answer += block.text;
        if (block.type === 'mcp_tool_use') used.push(block.name);
      }
      if (!answer.trim()) {
        answer = 'No answer came back for that one. Try rephrasing it.';
      }
    } catch (error) {
      // The slot stays spent. Refunding it on failure would make the limit
      // "ten successes", which is an unbounded number of requests.
      const detail = error instanceof Error ? error.message : 'unknown';
      return json({ error: `The model call failed: ${detail}` }, 502, cors);
    }

    // Record which tools actually ran. Fire and forget: the reader has their
    // answer, and a failed bookkeeping write should not cost them it.
    if (row?.id) {
      await fetch(`${env.SUPABASE_URL}/rest/v1/qa_request?id=eq.${row.id}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: env.SUPABASE_ANON_KEY,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ tools: used }),
      }).catch(() => undefined);
    }

  return json({ answer, tools: used }, 200, cors);
}
