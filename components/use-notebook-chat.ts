'use client';

import { useEffect, useRef, useState } from 'react';
import { latestTurn, readChatEvents, type ChatAction, type ChatMessage, type Conversation } from '@/lib/chat';

async function requireOk(response: Response, fallback: string) {
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || fallback);
}

export function useNotebookChat(
  notebookId: string | null,
  onCreate: (conversation: Conversation) => void,
  onComplete?: () => void,
) {
  const [conversation, setConversation] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [phase, setPhase] = useState<'loading' | 'generating' | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  function reset() {
    if (active.current) return;
    setConversation(null);
    setMessages([]);
    setQuestion('');
    setStatus('');
    setError('');
  }

  async function open(id: string) {
    if (active.current) return false;
    const request = new AbortController();
    active.current = request;
    setPhase('loading');
    setStatus('');
    setError('');
    try {
      const response = await fetch(`/api/conversations/${id}`, { signal: request.signal });
      await requireOk(response, 'Could not open the conversation. Try again.');
      const rows: ChatMessage[] = await response.json();
      if (active.current !== request) return false;
      setMessages(rows);
      if (id !== conversation) setQuestion('');
      setConversation(id);
      return true;
    } catch (error) {
      if (!request.signal.aborted) setError(error instanceof Error ? error.message : 'Could not open the conversation. Try again.');
      return false;
    } finally {
      if (active.current === request) {
        active.current = null;
        setPhase(null);
      }
    }
  }

  async function generate(action: ChatAction) {
    if (!notebookId || active.current) return;
    const turn = action.action === 'send' ? null : latestTurn(messages);
    if (action.action !== 'send' && (!conversation || turn?.question.id !== action.questionId)) return;
    const request = new AbortController();
    active.current = request;
    const text = action.action === 'retry' ? turn!.question.content : action.question;
    const earlier = turn ? messages.slice(0, turn.index) : messages;
    let saved = messages;
    let user: ChatMessage = { id: turn?.question.id ?? 'pending-question', role: 'user', content: text, citations: [] };
    let answer: ChatMessage = { id: turn?.answer?.id ?? 'pending-answer', role: 'assistant', content: '', citations: [] };
    let started = false;

    if (action.action === 'send') setQuestion('');
    setMessages([...earlier, user, answer]);
    setPhase('generating');
    setStatus('');
    setError('');
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notebookId, conversationId: conversation, ...action }), signal: request.signal,
      });
      await requireOk(response, 'Could not send the question. Try again.');
      if (!response.body) throw new Error('The answer didn’t finish. Try again.');
      let frameId: number | null = null;
      const scheduleFlush = () => {
        if (frameId !== null) return;
        if (typeof requestAnimationFrame !== 'function') {
          setMessages([...earlier, user, answer]);
          return;
        }
        frameId = requestAnimationFrame(() => {
          frameId = null;
          if (active.current === request) setMessages([...earlier, user, answer]);
        });
      };
      const cancelFlush = () => {
        if (frameId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(frameId);
          frameId = null;
        }
      };

      try {
        for await (const event of readChatEvents(response.body)) {
          request.signal.throwIfAborted();
          if (event.type === 'start') {
            started = true;
            user = { ...user, id: event.questionId };
            if (action.action === 'send') saved = [...earlier, user];
            setConversation(event.conversationId);
            if (!conversation) onCreate({ id: event.conversationId, title: text.trim().slice(0, 80) });
          } else if (event.type === 'sources') {
            answer = { ...answer, citations: event.sources };
          } else if (event.type === 'text') {
            answer = { ...answer, content: answer.content + event.text };
            scheduleFlush();
          } else if (event.type === 'done') {
            cancelFlush();
            setMessages([...earlier, user, event.message]);
            onComplete?.();
            return;
          } else if (event.type === 'error') {
            throw new Error(event.error);
          }
        }
      } finally {
        cancelFlush();
      }
      throw new Error('The answer didn’t finish. Try again.');
    } catch (error) {
      if (active.current !== request) return;
      setMessages(saved);
      if (action.action === 'send' && !started) setQuestion(draft => draft || text);
      if (request.signal.aborted) setStatus('Generation stopped.');
      else {
        const message = error instanceof Error ? error.message : 'Could not answer the question. Try again.';
        setError(action.action === 'edit' ? `Changes weren’t saved. ${message}` : message);
      }
    } finally {
      if (active.current === request) {
        active.current = null;
        setPhase(null);
      }
    }
  }

  return {
    conversation, messages, question, setQuestion, phase, status, error, open, reset, generate,
    stop: () => { if (phase === 'generating') active.current?.abort(); },
  };
}
