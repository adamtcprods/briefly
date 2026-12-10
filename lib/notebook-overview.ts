import { createHash } from 'node:crypto';

type Summary = {content: string};
export type OverviewDocument = {
  id: string;
  filename: string;
  source_type?: string;
  status: string;
  summary_status: string;
  summaries: Summary[] | Summary | null;
};

export function overviewSnapshot(documents: OverviewDocument[]) {
  const pdfs = documents.filter(doc => (doc.source_type ?? 'pdf') === 'pdf');
  const sources = pdfs.flatMap(doc => {
    const summary = Array.isArray(doc.summaries) ? doc.summaries[0] : doc.summaries;
    return doc.status === 'ready' && doc.summary_status === 'ready' && summary?.content.trim()
      ? [{id: doc.id, filename: doc.filename, content: summary.content}]
      : [];
  }).sort((a, b) => a.id.localeCompare(b.id));
  const pending = pdfs.filter(doc => doc.status !== 'failed' && (
    doc.status !== 'ready' || ['queued', 'processing'].includes(doc.summary_status)
  )).length;
  const revision = !pending && sources.length
    ? createHash('sha256').update(JSON.stringify(sources)).digest('hex')
    : null;
  return {revision, included: sources.length, pending, sources};
}
