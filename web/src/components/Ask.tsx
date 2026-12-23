/**
 * Ask NSE what this page cannot answer.
 *
 * Scoped on purpose. The screen already carries price, P/E, upside, promoter
 * holding and the signal verdicts, and answering those here would mean paying
 * for a model call to read out a number printed a few inches above -- one that
 * could then disagree with it. What it covers instead is the gap: corporate
 * actions, moving averages, volatility, index valuation. The suggestions below
 * exist mostly to teach that boundary, because an empty box invites exactly
 * the questions this is not for.
 */

import { useState } from 'react';

import { AskError, ask, askConfigured, labelFor, type Answer } from '../lib/ask';
import { authConfigured, signInWithGoogle } from '../lib/supabase';
import { Answer as Rendered } from './Answer';

interface Props {
  /** Shown in the suggestions so they read as being about this company. */
  name: string;
  /** NSE symbol, sent alongside the name so the model resolves the right one. */
  ticker: string;
  signedIn: boolean;
}

/**
 * A short chip label and the question it sends.
 *
 * Two fields rather than deriving the label by stripping the company name out
 * of the sentence: that produced "Has had any split, bonus or demerger?" on the
 * first render against real data.
 */
const SUGGESTIONS: { label: string; question: (name: string) => string }[] = [
  {
    label: 'Splits & bonuses',
    question: (n) => `Has ${n} had any split, bonus or demerger? Give the ex-dates.`,
  },
  {
    label: 'Moving averages',
    question: (n) => `Is ${n} above its 50-day and 200-day moving average?`,
  },
  { label: '52-week high', question: (n) => `How far is ${n} from its 52-week high?` },
  { label: 'Unusual volume', question: (n) => `Has ${n} seen unusual volume recently?` },
];

export function Ask({ name, ticker, signedIn }: Props) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  if (!askConfigured) return null;

  const submit = async (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length < 3 || asking) return;
    setAsking(true);
    setError(null);
    setAnswer(null);
    try {
      // Both, because the name is what a reader types and the ticker is what
      // resolves unambiguously -- "Ambika" matches several, AMBIKCO matches one.
      setAnswer(await ask(trimmed, `${name} (${ticker})`));
    } catch (caught) {
      setError(caught instanceof AskError ? caught.message : 'Something went wrong.');
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="panel p-4">
      <h2 className="text-sm font-medium text-ink-200">Ask the exchange</h2>
      <p className="mb-3 text-xs text-ink-600">
        Corporate actions, moving averages, volatility and index context, answered
        from NSE's own data. Price, P/E and upside are already on this page.
      </p>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(question);
        }}
        className="flex gap-2"
      >
        <input
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder={`Has ${name} had a bonus or split?`}
          maxLength={2000}
          className="min-w-0 flex-1 rounded border border-ink-800 bg-ink-950 px-2.5 py-1.5
                     text-sm text-ink-100 placeholder:text-ink-700 focus:border-accent
                     focus:outline-none"
        />
        <button
          type="submit"
          disabled={asking || question.trim().length < 3}
          className="shrink-0 rounded border border-ink-800 px-3 py-1.5 text-sm text-ink-200
                     hover:border-ink-700 hover:text-ink-100 disabled:opacity-40"
        >
          {asking ? 'Asking…' : 'Ask'}
        </button>
      </form>

      {!signedIn && authConfigured && (
        // Not a disabled box. The limit is enforced by a row-level security
        // policy on the insert, so an unauthenticated press fails at the
        // endpoint regardless -- there is no reason to hide the field, only to
        // say why pressing it will not work yet.
        <p className="mt-2 text-xs text-ink-600">
          <button onClick={() => void signInWithGoogle()} className="text-accent hover:underline">
            Sign in
          </button>{' '}
          to ask — ten questions a day. Everything else on the site stays open.
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5">
        {SUGGESTIONS.map(({ label, question: build }) => {
          const text = build(name);
          return (
            <button
              key={label}
              title={text}
              onClick={() => {
                setQuestion(text);
                void submit(text);
              }}
              disabled={asking}
              className="rounded border border-ink-800 px-2 py-0.5 text-[11px] text-ink-500
                         hover:border-ink-700 hover:text-ink-300 disabled:opacity-40"
            >
              {label}
            </button>
          );
        })}
      </div>

      {asking && (
        // Said plainly because it is true: the model resolves the symbol, calls
        // NSE, and writes an answer. Ten seconds of a blank panel reads as a
        // broken button.
        <p className="mt-3 text-xs text-ink-600">
          Querying NSE — this usually takes ten to twenty seconds.
        </p>
      )}

      {error && <p className="mt-3 text-xs text-sell">{error}</p>}

      {answer && (
        <div className="mt-3 border-t border-ink-800 pt-3">
          <Rendered text={answer.answer} />
          {answer.tools.length > 0 && (
            // Which tools ran, so the answer is traceable to a source rather
            // than arriving as an oracle. Also the honest signal when the model
            // answered from its own knowledge instead: an empty list.
            <p className="mt-2 text-[11px] text-ink-600">
              NSE tools used: {[...new Set(answer.tools)].map(labelFor).join(', ')}
            </p>
          )}
          <p className="mt-2 text-[11px] text-ink-700">
            Generated from NSE data for information only. Not investment advice, and
            not checked against the figures above.
          </p>
        </div>
      )}
    </div>
  );
}
