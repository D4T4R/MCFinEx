/**
 * Renders the small Markdown subset the question box emits.
 *
 * Answers arrived as literal pipes and asterisks, because the panel showed
 * them as pre-wrapped text -- a table of corporate actions is exactly the shape
 * the model should reach for, and exactly the shape that reads worst unstyled.
 *
 * Hand-rolled rather than react-markdown, which is roughly 40 KB gzipped
 * against a CompanyPage chunk of 12 KB. That trade is worth it for arbitrary
 * Markdown from an unknown source; here the producer is a system prompt we
 * write, naming exactly four constructs.
 *
 * The parsing lives in lib/markdown.ts and is tested there. This file is only
 * the mapping to elements, which fails visibly if it fails at all.
 *
 * No HTML is interpreted: every value reaches the DOM as a React text node, so
 * a model that emits a <script> tag renders the characters, not the element.
 */

import { bold, parse } from '../lib/markdown';

function Text({ children }: { children: string }) {
  return (
    <>
      {bold(children).map((run, i) =>
        run.strong
          ? <strong key={i} className="font-medium text-ink-100">{run.text}</strong>
          : <span key={i}>{run.text}</span>,
      )}
    </>
  );
}

export function Answer({ text }: { text: string }) {
  return (
    <div className="text-sm leading-relaxed text-ink-200">
      {parse(text).map((block, i) => {
        if (block.kind === 'paragraph') {
          return <p key={i} className="my-2"><Text>{block.text}</Text></p>;
        }
        if (block.kind === 'bullets') {
          return (
            <ul key={i} className="my-2 list-disc space-y-0.5 pl-4">
              {block.items.map((item, n) => (
                <li key={n}><Text>{item}</Text></li>
              ))}
            </ul>
          );
        }
        return (
          // Scrolls rather than wraps: a seven-column table of dated actions
          // squeezed into a narrow panel turns every cell into three lines.
          <div key={i} className="my-2 overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr>
                  {block.header.map((cell, n) => (
                    <th
                      key={n}
                      className="whitespace-nowrap border-b border-ink-700 px-2 py-1
                                 text-left font-medium text-ink-400"
                    >
                      <Text>{cell}</Text>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, n) => (
                      <td
                        key={n}
                        className="whitespace-nowrap border-b border-ink-800/60 px-2 py-1
                                   text-ink-200"
                      >
                        <Text>{cell}</Text>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
