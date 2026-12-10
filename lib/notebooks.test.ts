import { describe, expect, test } from 'bun:test';
import { filterNotebooks, sortNotebooks } from './notebooks';

const notebooks = [
  { id: 'latest', title: 'Field Research' },
  { id: 'earlier', title: 'Reading Notes' },
  { id: 'oldest', title: 'Research Archive' },
];

describe('filterNotebooks', () => {
  test('matches part of a notebook title regardless of case and outer whitespace', () => {
    expect(filterNotebooks(notebooks, '  RESEARCH  ').map(book => book.id)).toEqual(['latest', 'oldest']);
  });

  test('shows the full collection for a blank query', () => {
    expect(filterNotebooks(notebooks, '  ')).toEqual(notebooks);
  });

  test('ignores non-title metadata and returns no matches', () => {
    expect(filterNotebooks(notebooks, 'oldest')).toEqual([]);
  });
});

describe('sortNotebooks', () => {
  const entries = [
    { id: 'b', title: 'notes 10', created_at: '2026-01-02T00:00:00Z' },
    { id: 'c', title: 'Research', created_at: '2026-01-03T00:00:00Z' },
    { id: 'a', title: 'Notes 2', created_at: '2026-01-01T00:00:00Z' },
  ];

  test('sorts titles naturally and without changing the input', () => {
    expect(sortNotebooks(entries, 'title').map(book => book.id)).toEqual(['a', 'b', 'c']);
    expect(entries.map(book => book.id)).toEqual(['b', 'c', 'a']);
  });

  test('sorts by creation date in both directions', () => {
    expect(sortNotebooks(entries, 'newest').map(book => book.id)).toEqual(['c', 'b', 'a']);
    expect(sortNotebooks(entries, 'oldest').map(book => book.id)).toEqual(['a', 'b', 'c']);
  });

  test('breaks ties deterministically', () => {
    const tied = entries.map(book => ({ ...book, title: 'Same', created_at: '2026-01-01T00:00:00Z' }));
    expect(sortNotebooks(tied, 'title').map(book => book.id)).toEqual(['a', 'b', 'c']);
    expect(sortNotebooks(tied, 'newest').map(book => book.id)).toEqual(['a', 'b', 'c']);
  });
});
