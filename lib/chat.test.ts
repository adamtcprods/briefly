import { expect, test } from 'bun:test';
import { latestTurn, readChatEvents, type ChatMessage } from './chat';

const message = (id: string, role: ChatMessage['role']): ChatMessage => ({ id, role, content: '', citations: [] });

test('targets the latest saved question and its answer', () => {
  const first = message('first', 'user');
  const latest = message('latest', 'user');
  const reply = message('reply', 'assistant');
  expect(latestTurn([first, latest, reply])).toEqual({ question: latest, answer: reply, index: 1 });
});

test('an unanswered question does not reuse an earlier reply', () => {
  const latest = message('latest', 'user');
  expect(latestTurn([message('first', 'user'), message('previous-reply', 'assistant'), latest])).toEqual({ question: latest, index: 2 });
  expect(latestTurn([])).toBeNull();
});

test('decodes interrupted chunks, multibyte text and a final event without a newline', async () => {
  const data = new TextEncoder().encode('{"type":"text","text":"Café"}\n{"type":"error","error":"Try again."}');
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of data) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const events = [];
  for await (const event of readChatEvents(body)) events.push(event);
  expect(events).toEqual([{ type: 'text', text: 'Café' }, { type: 'error', error: 'Try again.' }]);
  expect(body.locked).toBe(false);
});

test('stopping consumption cancels the stream and releases the reader', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"type":"text","text":"first"}\n')); },
    cancel() { cancelled = true; },
  });
  const events = readChatEvents(body);
  expect((await events.next()).value).toEqual({ type: 'text', text: 'first' });
  await events.return(undefined);
  expect(cancelled).toBe(true);
  expect(body.locked).toBe(false);
});
