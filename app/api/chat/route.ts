import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { authenticated } from '@/lib/supabase';
import { CitationFilter, type Source } from '@/lib/citations';
import { latestTurn, QUESTION_LIMIT, type ChatEvent } from '@/lib/chat';
import { streamGeminiAnswer } from '@/lib/gemini-chat';
import { searchChatChunks } from '@/lib/retrieval';
import { cleanText, isUuid } from '@/lib/validation';

export const runtime = 'nodejs';

const failure = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(request: Request) {
  const auth = await authenticated();
  if (!auth) return failure('Unauthorized', 401);
  const { db } = auth;
  const { notebookId, conversationId, question, questionId, action = 'send' } = await request.json().catch(() => null) ?? {};
  if (!isUuid(notebookId) || (conversationId != null && !isUuid(conversationId))) return failure('Invalid notebook or conversation.', 400);
  if (action !== 'send' && action !== 'edit' && action !== 'retry') return failure('Invalid chat action.', 400);
  if (action !== 'send' && (!isUuid(conversationId) || !isUuid(questionId))) return failure('Select a saved question.', 400);
  const cleanQuestion = action === 'retry' ? null : cleanText(question, QUESTION_LIMIT);
  if (action !== 'retry' && (!cleanQuestion || typeof question !== 'string' || question.length > QUESTION_LIMIT)) {
    return failure(`Enter a question of up to ${QUESTION_LIMIT} characters.`, 400);
  }

  const { data: book } = await db.from('notebooks').select('id').eq('id', notebookId).maybeSingle();
  if (!book) return failure('Notebook not found.', 404);
  let conversation: string;
  let existingMessages: { id: string; role: 'user' | 'assistant'; content: string }[] = [];
  if (isUuid(conversationId)) {
    const { data } = await db.from('conversations').select('id').eq('id', conversationId).eq('notebook_id', notebookId).maybeSingle();
    if (!data) return failure('Conversation not found.', 404);
    conversation = data.id;
    const { data: recent, error: recentError } = await db.from('messages').select('id,role,content')
      .eq('conversation_id', conversation)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(8);
    if (recentError) return failure('Could not load the conversation. Try again.', 500);
    existingMessages = (recent ?? []).reverse() as { id: string; role: 'user' | 'assistant'; content: string }[];
  } else {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    const { data, error } = await db.from('conversations').insert({ notebook_id: notebookId, title: cleanQuestion!.slice(0, 80) }).select('id').single();
    if (error) return failure('Could not start the conversation. Try again.', 500);
    conversation = data.id;
  }

  let text: string;
  let userId: string;
  let previousAnswerId: string | undefined;
  let history: { role: 'user' | 'assistant'; content: string }[];
  if (action === 'send') {
    text = cleanQuestion!;
    const { data, error } = await db.from('messages').insert({ conversation_id: conversation, role: 'user', content: text }).select('id').single();
    if (error) return failure('Could not save the question. Try again.', 500);
    userId = data.id;
    history = existingMessages.slice(-6).map(({ role, content }) => ({ role, content }));
  } else {
    const turn = latestTurn(existingMessages);
    if (!turn || turn.question.id !== questionId) return failure('This is no longer the latest question. Reopen the conversation and try again.', 409);
    userId = turn.question.id;
    previousAnswerId = turn.answer?.id;
    text = action === 'retry' ? turn.question.content : cleanQuestion!;
    history = existingMessages.slice(0, turn.index).slice(-6).map(({ role, content }) => ({ role, content }));
  }

  const encoder = new TextEncoder();
  const cancellation = new AbortController();
  const signal = AbortSignal.any([request.signal, cancellation.signal]);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: ChatEvent) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
      };
      try {
        emit({ type: 'start', conversationId: conversation, questionId: userId });
        signal.throwIfAborted();
        const matches = await searchChatChunks(db, notebookId, text, signal);
        const sources: Source[] = matches.map((m, i) => ({
          id: `S${i + 1}`, documentId: m.document_id, filename: m.filename, page: m.page_number,
        }));
        emit({ type: 'sources', sources });
        const filter = new CitationFilter(sources);
        let answer = '';
        const append = (text: string) => { if (text) { answer += text; emit({ type: 'text', text }); } };
        if (!sources.length) append('I couldn’t find matching passages in your sources. Try rephrasing your question or checking that the document has finished processing.');
        else {
          const passages = matches.map((m, i) => `[S${i + 1}] ${m.content}`).join('\n\n');
          const tokens = streamGeminiAnswer({
            question: text, passages, history, signal,
            apiKey: process.env.GEMINI_API_KEY,
            model: process.env.GEMINI_MODEL,
            fallbackModel: process.env.GEMINI_FALLBACK_MODEL,
          });
          for await (const token of tokens) {
            signal.throwIfAborted();
            append(filter.push(token));
          }
          append(filter.push('', true));
          if (!answer.trim()) throw new Error('The answer was empty. Try again.');
          if (!filter.used.size) append('\n\nNo verifiable source citation was returned; check the source documents before relying on this answer.');
        }

        signal.throwIfAborted();
        const citations = sources.filter(s => filter.used.has(s.id));
        const message = { id: previousAnswerId ?? randomUUID(), role: 'assistant' as const, content: answer, citations };
        const reply = { ...message, conversation_id: conversation };
        // Replace the original question and reply in one write. Stopped or failed edits leave both intact.
        const { error } = action === 'edit'
          ? await db.from('messages').upsert([{ id: userId, conversation_id: conversation, role: 'user', content: text, citations: [] }, reply])
          : previousAnswerId
            ? await db.from('messages').update({ content: answer, citations }).eq('id', previousAnswerId).eq('conversation_id', conversation)
            : await db.from('messages').insert(reply);
        if (error) throw new Error('Could not save the answer. Try again.');
        emit({ type: 'done', message });
      } catch (error) {
        emit({ type: 'error', error: error instanceof Error ? error.message : 'Could not answer the question. Try again.' });
      } finally {
        if (!cancellation.signal.aborted) controller.close();
      }
    },
    cancel() { cancellation.abort(); },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' } });
}
