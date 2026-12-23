/**
 * One company: what the signals said, and why.
 *
 * Every signal shows its rule alongside its verdict. A BUY with no visible
 * threshold is an assertion; with the threshold it is a reading the reader can
 * disagree with, which is the only honest form for a mechanical screen.
 */

import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { Ask } from '../components/Ask';
import { BoardChip, FlagChip, TierChip, VerdictChip } from '../components/Chips';
import { Chart } from '../components/Chart';
import { loadCompany } from '../data/remote';
import { money, percent, plain, unratedNote } from '../lib/format';
import { WEEKLY_QUOTA, type RequestState } from '../lib/useRequests';
import { authConfigured } from '../lib/supabase';
import { TIER_HELP, type Company, type CompanyDetail, type Listed, type Trend } from '../types';

function TrendChart({ trend }: { trend: Trend }) {
  const option = {
    backgroundColor: 'transparent',
    grid: { left: 52, right: 16, top: 16, bottom: 28 },
    tooltip: { trigger: 'axis', backgroundColor: '#1e293b', borderColor: '#334155',
               textStyle: { color: '#e2e8f0', fontSize: 12 } },
    xAxis: {
      type: 'category',
      data: trend.forecast_period
        ? [...trend.periods, trend.forecast_period]
        : trend.periods,
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#64748b', fontSize: 10 },
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#64748b', fontSize: 10 },
    },
    series: [
      {
        type: 'bar',
        data: trend.values,
        itemStyle: { color: '#3b82f6', borderRadius: [2, 2, 0, 0] },
      },
      // The forecast is drawn apart from the reported bars, in a different
      // colour: it is a projection, and a reader must not have to work out which
      // of these actually happened.
      ...(trend.forecast != null
        ? [{
            type: 'bar',
            data: [...trend.values.map(() => null), trend.forecast],
            itemStyle: {
              color: 'transparent',
              borderColor: '#fbbf24',
              borderWidth: 1.5,
              borderType: 'dashed' as const,
              borderRadius: [2, 2, 0, 0],
            },
          }]
        : []),
    ],
  };

  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between">
        <h4 className="text-sm font-medium text-ink-200">{trend.label}</h4>
        <p className="text-xs text-ink-600">
          TTM {plain(trend.ttm, 0)}
          {trend.ttm_growth_pct != null && (
            <span className={trend.ttm_growth_pct >= 0 ? 'text-buy' : 'text-sell'}>
              {' '}{percent(trend.ttm_growth_pct, 1)}
            </span>
          )}
        </p>
      </div>
      <Chart option={option} style={{ height: 160 }} />
      {trend.forecast != null && (
        <p className="text-[11px] text-ink-600">
          Dashed bar is a projection for {trend.forecast_period}, confidence{' '}
          {trend.confidence.toLowerCase()}.{trend.note && ` ${trend.note}`}
        </p>
      )}
    </div>
  );
}

/**
 * Asking for this company's financials.
 *
 * Says when, not just whether. The nightly job collects these, so a request
 * answered at once would be a promise nothing here can keep -- and a reader who
 * expects numbers immediately reads the unchanged page as a failure.
 */
function RequestControl({
  ticker, requests, signedIn,
}: {
  ticker: string;
  requests: RequestState;
  signedIn: boolean;
}) {
  if (!signedIn) {
    return (
      <p className="text-xs text-ink-600">
        Sign in to ask for this company\u2019s financials. They are collected
        overnight, {WEEKLY_QUOTA} companies a week per account.
      </p>
    );
  }

  if (requests.pending.has(ticker)) {
    return (
      <p className="text-sm text-hold">
        Requested. The figures are collected overnight, so they should be here
        tomorrow.
      </p>
    );
  }

  const spent = requests.remaining === 0;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        onClick={() => void requests.request(ticker)}
        disabled={spent || requests.loading}
        className={`rounded-md px-3 py-1.5 text-sm ring-1 transition-colors ${
          spent
            ? 'cursor-not-allowed bg-ink-900 text-ink-600 ring-ink-800'
            : 'bg-accent/15 text-accent ring-accent/40 hover:bg-accent/25'
        }`}
      >
        {requests.loading ? 'Requesting\u2026' : 'Request financials'}
      </button>
      <p className="text-xs text-ink-600">
        {spent
          ? `No requests left this week. The limit is ${WEEKLY_QUOTA} in seven days.`
          : `${requests.remaining} of ${WEEKLY_QUOTA} left this week \u00b7 collected overnight`}
      </p>
      {requests.error && (
        <p className="w-full text-xs text-sell">{requests.error}</p>
      )}
    </div>
  );
}

function Figure({ label, value, hint, note }: {
  label: string; value: string; hint?: string; note?: string;
}) {
  return (
    <div title={hint}>
      <dt className="text-[11px] uppercase tracking-wide text-ink-600">{label}</dt>
      {/* A noted figure is dimmed to the muted ink: the number is still shown,
          because withholding a figure the screen computed is its own kind of
          lie, but it must not sit at the same weight as one the screen will
          stand behind. */}
      <dd className={`tnum text-base ${note ? 'text-ink-400' : 'text-ink-100'}`}>{value}</dd>
      {note && <p className="mt-0.5 text-[10px] leading-tight text-ink-600">{note}</p>}
    </div>
  );
}

/**
 * The header renders from the screen payload already in memory; the signal
 * breakdown and quarterly history are fetched per company.
 *
 * This used to say that a missing detail file was "a normal state, not an
 * error", because publish wrote detail only for companies that reached a tier.
 * It was the rationalisation that hid the bug: 878 of 2,706 companies -- TCS,
 * Reliance, L&T, Hindustan Unilever and Infosys among them -- were linked from
 * the screener straight to a 404, and the page explained it away instead of
 * reporting it. Publish now writes a file for every screened company, so a
 * failed fetch is a real failure and is shown as one.
 */
export function CompanyPage({
  byId, listedById, requests, signedIn,
}: {
  byId: Map<string, Company>;
  listedById: Map<string, Listed>;
  requests: RequestState;
  signedIn: boolean;
}) {
  const { id } = useParams<{ id: string }>();
  const summary = id ? byId.get(id) : undefined;
  const listed = id && !summary ? listedById.get(id) : undefined;
  const [detail, setDetail] = useState<CompanyDetail | null>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    setDetail(null);
    setError(null);
    loadCompany(id)
      .then((d) => alive && setDetail(d))
      .catch((e) => alive && setError(e instanceof Error ? e : new Error(String(e))));
    return () => { alive = false; };
  }, [id]);

  // Whichever source has it. The detail file is richer, the screen payload is
  // always there.
  const head = detail ?? summary;

  // Listed, priced, never screened. A real company we do not cover -- which is
  // a different answer from "no such company", and the whole reason the payload
  // carries this list at all.
  if (!head && listed) {
    return (
      <div className="space-y-4">
        <div className="panel p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-xl font-semibold text-ink-50">{listed.ticker}</h1>
                <BoardChip board={listed.board} />
              </div>
              <p className="mt-0.5 text-sm text-ink-400">{listed.name}</p>
            </div>
            <Link to="/" className="text-sm text-ink-400 hover:text-accent">
              ← Screener
            </Link>
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-5 sm:grid-cols-3">
            <Figure label="Price" value={money(listed.price)} />
          </dl>
        </div>
        <div className="panel p-4">
          <h2 className="text-sm font-medium text-ink-200">Not screened</h2>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-400">
            {listed.board === 'SME'
              ? 'This is an SME-platform company. The price is refreshed every '
                + 'night, but its financials are not fetched automatically \u2014 the '
                + 'board is large and its filings are lighter, so they are '
                + 'collected on request instead.'
              : 'The price is refreshed every night, but financials for this '
                + 'company have not been collected yet.'}
          </p>
          <p className="mt-2 max-w-2xl text-xs text-ink-600">
            Without them there are no signals, no valuation and no tier \u2014 so it
            does not appear in the screen or the charts.
          </p>

          {authConfigured && (
            <div className="mt-4 border-t border-ink-800 pt-4">
              <RequestControl ticker={listed.ticker} requests={requests}
                              signedIn={signedIn} />
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!head) {
    return (
      <div className="panel p-8 text-center">
        <p className="text-sm text-ink-300">
          {error ? error.message : `No company published under ${id}.`}
        </p>
        <Link to="/" className="mt-3 inline-block text-sm text-accent hover:underline">
          Back to the screener
        </Link>
      </div>
    );
  }
  if (!detail && !error) {
    return <div className="panel p-8 text-center text-sm text-ink-600">Loading…</div>;
  }

  // Unrated rather than absent. `_pe` marks the signal unavailable when it
  // cannot place the ratio against a sector median, and Jio Platforms is the
  // case that matters: a P/E of 1,019 on earnings that span its IPO, 24th
  // highest of 2,332 against a median of 30.5, with no sector assigned. The
  // screen already declines to judge it; the header should not quietly assert
  // it at the same weight as the price.
  // From `summary`, not `head`: `head` prefers the detail file, and the detail
  // file has no stock_pe at all. The fundamentals live in screen.json and only
  // there, which is why fetching company/<id>.json and finding no P/E looks
  // like missing data when it is just the wrong file.
  const peNote = unratedNote(
    summary?.stock_pe, detail?.signals.find((s) => s.key === 'pe'));

  return (
    <div className="space-y-4">
      <div className="panel p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-semibold text-ink-50">{head.ticker}</h1>
              <TierChip tier={head.tier} title={TIER_HELP[head.tier]} />
              <BoardChip board={head.board} />
            </div>
            <p className="mt-0.5 text-sm text-ink-400">
              {head.name}
              {head.sector && <span className="text-ink-600"> · {head.sector}</span>}
            </p>
            {head.flags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {head.flags.map((flag) => <FlagChip key={flag} flag={flag} />)}
              </div>
            )}
          </div>
          <Link to="/" className="text-sm text-ink-400 hover:text-accent">
            ← Screener
          </Link>
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-6">
          <Figure label="Price" value={money(head.price)} />
          <Figure label="EV/EBITDA target" value={money(detail ? detail.targets.ev_ebitda : summary?.target ?? null)}
                  hint="The headline model: enterprise value from forecast EBITDA, net of cash." />
          <Figure label="Upside" value={percent(head.upside_pct, 1)} />
          <Figure label="Entry 3/4" value={money(head.entry_3by4)}
                  hint="Three quarters of the target: the looser entry." />
          <Figure label="Entry 2/3" value={money(head.entry_2by3)}
                  hint="Two thirds of the target: where the model calls it actionable." />
          <Figure label="Models agreeing" value={`${head.models_agreeing}/3`}
                  hint="EV/EBITDA, P/E on yearly earnings, P/E on quarterly." />
          {/* The reason is taken from the signal rather than re-derived here.
              `_pe` withholds a verdict when there is no stock P/E or no sector
              median, and a newly listed company has earnings spanning its IPO
              -- conditions that live in screening.py and will change there.
              Restating them in TypeScript is how the detail page came to
              contradict the publisher over which companies get a file. */}
          <Figure label="P/E" value={plain(summary?.stock_pe)} note={peNote}
                  hint={peNote
                    ? 'The screen does not rate this P/E; the figure is shown for reference only.'
                    : 'Trailing price to earnings, against the sector median.'} />
        </dl>
      </div>

      {!detail && (
        <div className="panel p-4">
          {/* Every screened company has a detail file now, so reaching here
              means the fetch failed rather than that the company is somehow
              lesser. The old wording blamed the company's tier, which was both
              untrue and the reason TCS read as having no data. */}
          <p className="text-sm text-ink-300">
            The signal breakdown and quarterly history could not be loaded.
          </p>
          <p className="mt-1 text-xs text-ink-600">
            {error ? error.message : 'The figures above are from the screen itself.'}
          </p>
        </div>
      )}

      {detail && (
      <div className="panel overflow-hidden">
        <h2 className="border-b border-ink-800 px-4 py-2.5 text-sm font-medium text-ink-200">
          Signals · {detail.buy_signals} BUY, {detail.sell_signals} SELL of {detail.scored} scored
        </h2>
        <table className="w-full text-sm">
          <tbody>
            {detail.signals.map((signal) => (
              <tr key={signal.key} className="border-b border-ink-900 last:border-0">
                <td className="w-56 px-4 py-2 text-ink-200">{signal.label}</td>
                <td className="w-24 px-2 py-2"><VerdictChip verdict={signal.verdict} /></td>
                <td className="tnum w-24 px-2 py-2 text-right text-ink-100">
                  {signal.available ? plain(signal.value, 2) : '—'}
                </td>
                {/* The threshold, not advice. A verdict without its rule is an
                    assertion the reader cannot argue with. */}
                <td className="px-4 py-2 text-xs text-ink-600">{signal.rule}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}

      {detail && detail.trends.length > 0 && (
        <div className="panel p-4">
          <h2 className="mb-3 text-sm font-medium text-ink-200">Last eight quarters</h2>
          <div className="grid gap-6 lg:grid-cols-3">
            {detail.trends.map((trend) => (
              <TrendChart key={trend.label} trend={trend} />
            ))}
          </div>
        </div>
      )}

      {/* Last, deliberately. It answers what the page above does not, so it
          reads as a footnote to the data rather than a replacement for it. */}
      {head && (
        <Ask
          name={head.name ?? head.ticker}
          ticker={head.ticker}
          signedIn={signedIn}
        />
      )}

      {/* No disclaimer here. `detail.disclaimer` and `payload.disclaimer` are
          both SHORT_DISCLAIMER from publish.py, and Shell already prints it in
          the footer of every page -- so this rendered the identical paragraph
          twice, one under the other. */}
    </div>
  );
}
