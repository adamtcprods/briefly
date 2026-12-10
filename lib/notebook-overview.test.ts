import { expect, test } from 'bun:test';
import { overviewSnapshot, type OverviewDocument } from './notebook-overview';

function source(id: string, fields: Partial<OverviewDocument> = {}): OverviewDocument {
  return {id, filename: `${id}.pdf`, status: 'ready', summary_status: 'ready', summaries: {content: id}, ...fields};
}

test('waits for all pending sources before asking for an overview', () => {
  const snapshot = overviewSnapshot([
    source('ready'),
    source('extracting', {status: 'processing'}),
    source('summarizing', {summary_status: 'queued'}),
  ]);
  expect(snapshot).toMatchObject({revision: null, included: 1, pending: 2});
});

test('counts only available summaries and does not reuse failed summaries', () => {
  const snapshot = overviewSnapshot([
    source('ready', {summaries: [{content: 'source summary'}]}),
    source('failed-extraction', {status: 'failed', summary_status: 'queued'}),
    source('failed-summary', {summary_status: 'failed'}),
    source('blank-summary', {summaries: {content: '  '}}),
  ]);
  expect(snapshot).toMatchObject({included: 1, pending: 0, sources: [{id: 'ready', content: 'source summary'}]});
  expect(snapshot.revision).not.toBeNull();
  expect(overviewSnapshot([]).revision).toBeNull();
});

test('ignores row order but changes revision when a summary or source changes', () => {
  const a = source('a');
  const b = source('b');
  const original = overviewSnapshot([a, b]).revision;
  expect(overviewSnapshot([b, a]).revision).toBe(original);
  expect(overviewSnapshot([a]).revision).not.toBe(original);
  expect(overviewSnapshot([a, source('b', {summaries: {content: 'updated'}})]).revision).not.toBe(original);
});
