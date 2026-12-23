import { describe, expect, it } from 'vitest';

import { bold, parse } from './markdown';

describe('parse', () => {
  it('drops the |---| divider instead of rendering it as a row', () => {
    // The failure this guards: the divider becomes the first data row, every
    // real row shifts down one, and the table still looks perfectly normal.
    const blocks = parse([
      '| Ex-date | Action | Adj. factor |',
      '|---|---|---|',
      '| 2022-03-21 | Bonus 2:1 | 0.3333 |',
    ].join('\n'));
    expect(blocks).toHaveLength(1);
    const table = blocks[0] as Extract<typeof blocks[0], { kind: 'table' }>;
    expect(table.header).toEqual(['Ex-date', 'Action', 'Adj. factor']);
    expect(table.rows).toEqual([['2022-03-21', 'Bonus 2:1', '0.3333']]);
  });

  it('handles an alignment divider too', () => {
    const blocks = parse('| A | B |\n|:--|--:|\n| 1 | 2 |');
    const table = blocks[0] as Extract<typeof blocks[0], { kind: 'table' }>;
    expect(table.rows).toEqual([['1', '2']]);
  });

  it('keeps empty trailing cells rather than silently dropping a column', () => {
    // A buy-back with no adjustment factor is a real row; losing the blank
    // would shift every later cell left by one.
    const blocks = parse('| A | B | C |\n|---|---|---|\n| 2023-09-14 | Buy Back |  |');
    const table = blocks[0] as Extract<typeof blocks[0], { kind: 'table' }>;
    expect(table.rows[0]).toEqual(['2023-09-14', 'Buy Back', '']);
  });

  it('joins hard-wrapped prose into one paragraph', () => {
    const blocks = parse('The one event that changes\nhow you read the history\nis the bonus.');
    expect(blocks).toEqual([
      { kind: 'paragraph', text: 'The one event that changes how you read the history is the bonus.' },
    ]);
  });

  it('separates paragraphs on a blank line', () => {
    const blocks = parse('First para.\n\nSecond para.');
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'paragraph']);
  });

  it('reads a bullet list and strips the markers', () => {
    const blocks = parse('- one\n- two\n* three');
    expect(blocks).toEqual([{ kind: 'bullets', items: ['one', 'two', 'three'] }]);
  });

  it('keeps a table, prose and bullets in document order', () => {
    const blocks = parse([
      'Here are the actions:',
      '',
      '| D | A |',
      '|---|---|',
      '| x | y |',
      '',
      '- a note',
    ].join('\n'));
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'table', 'bullets']);
  });

  it('returns nothing for empty or whitespace-only input', () => {
    expect(parse('')).toEqual([]);
    expect(parse('\n  \n')).toEqual([]);
  });

  it('does not emit a headerless table from a lone divider', () => {
    expect(parse('|---|---|')).toEqual([]);
  });
});

describe('bold', () => {
  it('alternates plain and bold runs', () => {
    expect(bold('a **b** c')).toEqual([
      { text: 'a ', strong: false },
      { text: 'b', strong: true },
      { text: ' c', strong: false },
    ]);
  });

  it('leaves an unterminated run plain rather than bolding the rest', () => {
    // "**Bonus 2:1" with no closing pair would otherwise embolden everything
    // that follows it, including the disclaimer.
    const runs = bold('see **Bonus 2:1 and the rest');
    expect(runs.every((r) => !r.strong)).toBe(true);
  });

  it('handles text with no markers at all', () => {
    expect(bold('plain')).toEqual([{ text: 'plain', strong: false }]);
  });
});
