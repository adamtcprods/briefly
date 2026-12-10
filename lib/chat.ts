import type { Source } from './citations';

export const QUESTION_LIMIT = 4000;

export type ChatMessage = { id: string; role: 'user' | 'assistant'; content: string; citations: Source[] };
export type Conversation = { id: string; title: string };
export type ChatAction = { action: 'send'; question: string } |
  { action: 'edit'; questionId: string; question: string } |
  { action: 'retry'; questionId: string };
export type ChatEvent =
  | { type: 'start'; conversationId: string; questionId: string }
  | { type: 'sources'; sources: Source[] }
  | { type: 'text'; text: string }
  | { type: 'done'; message: ChatMessage }
  | { type: 'error'; error: string };

export function latestTurn<T extends Pick<ChatMessage, 'role'>>(messages: T[]) {
  const last = messages.at(-1);
  if (last?.role === 'user') return { question: last, index: messages.length - 1 };
  const previous = messages.at(-2);
  if (last?.role === 'assistant' && previous?.role === 'user') {
    return { question: previous, answer: last, index: messages.length - 2 };
  }
  return null;
}

export async function* readChatEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split('\n');
      pending = done ? '' : (lines.pop() ?? '');
      for (const line of lines) if (line.trim()) yield JSON.parse(line);
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
