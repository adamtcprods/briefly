export const NOTEBOOK_SEARCH_QUERY_LIMIT = 300;

export type SourceSearchHit = {
  document_id: string;
  filename: string;
  source_type: 'pdf' | 'image' | 'audio' | 'video';
  source_kind: 'filename' | 'pdf_chunk' | 'pdf_page' | 'image' | 'audio' | 'video_frame' | 'video_audio';
  page_number: number | null;
  start_ms: number | null;
  end_ms: number | null;
  excerpt: string | null;
};

export type ConversationSearchHit = {
  conversation_id: string;
  title: string;
  message_id: string | null;
  excerpt: string | null;
};

export type NotebookSearchResults = { sources: SourceSearchHit[]; conversations: ConversationSearchHit[] };

export function sourceSearchHref(hit: SourceSearchHit) {
  const fragment = hit.page_number !== null ? `#page=${hit.page_number}` : hit.start_ms !== null ? `#t=${hit.start_ms / 1000}` : '';
  return `/api/documents/${encodeURIComponent(hit.document_id)}/file${fragment}`;
}

export function sourceSearchLocation(hit: SourceSearchHit) {
  if (hit.page_number !== null) return `Page ${hit.page_number}`;
  if (hit.start_ms === null) return null;
  const seconds = Math.floor(hit.start_ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const time = `${minutes % 60}:${String(seconds % 60).padStart(2, '0')}`;
  const timestamp = minutes < 60 ? time : `${Math.floor(minutes / 60)}:${time.padStart(5, '0')}`;
  const kind = hit.source_kind === 'video_frame' ? 'Video frame' : hit.source_kind === 'video_audio' ? 'Video audio' : 'Audio';
  return `${kind} at ${timestamp}`;
}
