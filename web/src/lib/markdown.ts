/**
 * Parsing for the small Markdown subset the question box emits.
 *
 * Kept out of the component for the same reason `shapes.ts` is: a table that
 * fails to parse is obvious, but one that parses *wrongly* still renders as a
 * neat table -- with a header row shifted into the body, or a column dropped --
 * and the reader has no way to tell. These are dated corporate actions and
 * adjustment factors, so a quietly wrong row is worse than no row.
 *
 * The producer is a system prompt we write, which lists exactly four
 * constructs: paragraphs, "- " bullets, **bold**, and pipe tables. This parser
 * handles those and treats everything else as prose. The prompt and this file
 * have to agree; if one grows a construct the other must too.
 */

export type Block =
  | { kind: 'paragraph'; text: string }
  | { kind: 'bullets'; items: string[] }
  | { kind: 'table'; header: string[]; rows: string[][] };

const isTableRow = (line: string) => line.trim().startsWith('|');
const isBullet = (line: string) => /^\s*[-*]\s+/.test(line);

/**
 * The `|---|:--:|` line under a header. It is structure, not content, and
 * rendering it produces a row of dashes where the first data row should be.
 */
const isDivider = (line: string) => /^\|[\s:|-]+\|$/.test(line.trim());

const cells = (line: string) =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

export function parse(text: string): Block[] {
  const lines = text.split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] as string;
    if (!line.trim()) { i += 1; continue; }

    if (isTableRow(line)) {
      const raw: string[] = [];
      while (i < lines.length && isTableRow(lines[i] as string)) {
        raw.push(lines[i] as string);
        i += 1;
      }
      const body = raw.filter((r) => !isDivider(r));
      const header = body.length ? cells(body[0] as string) : [];
      const rows = body.slice(1).map(cells);
      // A single line of pipes with no data row is not a table; treating it as
      // one renders a header with an empty body, which looks like a loading bug.
      if (rows.length === 0 && raw.every(isDivider)) continue;
      blocks.push({ kind: 'table', header, rows });
      continue;
    }

    if (isBullet(line)) {
      const items: string[] = [];
      while (i < lines.length && isBullet(lines[i] as string)) {
        items.push((lines[i] as string).replace(/^\s*[-*]\s+/, '').trim());
        i += 1;
      }
      blocks.push({ kind: 'bullets', items });
      continue;
    }

    // Consecutive prose lines join into one paragraph, so a model that hard
    // wraps mid-sentence does not render as a column of fragments.
    const para: string[] = [];
    while (
      i < lines.length
      && (lines[i] as string).trim()
      && !isTableRow(lines[i] as string)
      && !isBullet(lines[i] as string)
    ) {
      para.push((lines[i] as string).trim());
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: para.join(' ') });
  }

  return blocks;
}

/**
 * Split on `**` into alternating plain and bold runs.
 *
 * An odd number of delimiters means the last run is unterminated; it stays
 * plain rather than bolding the remainder of the answer.
 */
export function bold(text: string): { text: string; strong: boolean }[] {
  const parts = text.split('**');
  const unterminated = parts.length % 2 === 0;
  return parts.map((part, i) => ({
    text: part,
    strong: i % 2 === 1 && !(unterminated && i === parts.length - 1),
  }));
}
