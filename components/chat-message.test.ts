import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatMessage } from '@/lib/chat';
import { MessageCopyButton, ResponseMessage } from './chat-message';

const message: ChatMessage = {
  id: 'answer',
  role: 'assistant',
  content: 'See [[S1]].',
  citations: [{ id: 'S1', documentId: 'notes', filename: 'Notes.pdf', page: 4 }],
};

describe('message copy action', () => {
  test('uses the provided label and leaves the status visually hidden until needed', () => {
    const html = renderToStaticMarkup(createElement(MessageCopyButton, { label: 'Copy question', getText: () => 'Why?' }));

    expect(html).toContain('aria-label="Copy question" title="Copy question"');
    expect(html).toContain('<span role="status" class="sr-only"></span>');
  });

  test('keeps copy unavailable during streaming and uses live source names', () => {
    const props = { message, thinking: false, sourceNames: new Map([['notes', 'Updated Notes.pdf']]), onCitation: () => {} };
    const streaming = renderToStaticMarkup(createElement(ResponseMessage, { ...props, streaming: true }));
    const finished = renderToStaticMarkup(createElement(ResponseMessage, { ...props, streaming: false }));

    expect(streaming).toContain('aria-label="[1, p. 4] Updated Notes.pdf, page 4"');
    expect(finished).toContain('aria-label="[1, p. 4] Updated Notes.pdf, page 4"');
    expect(streaming).not.toContain('Copy response');
    expect(finished).toContain('aria-label="Copy response" title="Copy response"');
  });
});
