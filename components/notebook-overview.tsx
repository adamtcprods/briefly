'use client';

import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';

export type Overview = {revision: string | null; included: number; pending: number};
type Props = {
  notebookId: string;
  overview: Overview;
  sourceCount: number;
  failedSources: {id: string; filename: string}[];
  onRetrySource: (id: string) => void;
  onSourcesChanged: () => Promise<void>;
};

type Result = {status: 'loading' | 'failed'} | {status: 'ready'; content: string};

export default function NotebookOverview({notebookId, overview, sourceCount, failedSources, onRetrySource, onSourcesChanged}: Props) {
  const {revision, included, pending} = overview;
  const [result, setResult] = useState<Result>({status: 'loading'});
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!revision) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/notebooks/${notebookId}`, {
          method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({revision}), signal: controller.signal,
        });
        if (response.status === 409 && !controller.signal.aborted) await onSourcesChanged();
        if (!response.ok) throw new Error('Could not create the notebook summary');
        const {content} = await response.json();
        if (!controller.signal.aborted) setResult({status: 'ready', content});
      } catch {
        if (!controller.signal.aborted) setResult({status: 'failed'});
      }
    }
    void load();
    return () => controller.abort();
  }, [notebookId, revision, attempt, onSourcesChanged]);

  const status = !sourceCount ? 'Add a PDF to get a summary of this notebook.'
    : pending ? 'Preparing sources for the notebook summary…'
    : !revision ? 'No sources could be summarized. Retry a failed source or add another PDF.'
    : result.status === 'loading' ? 'Putting the notebook summary together…'
    : result.status === 'failed' ? 'Couldn’t create the notebook summary.'
    : included < sourceCount ? `This summary covers ${included} of ${sourceCount} sources.` : '';

  return <>
    <div className="overview-status" role="status">{status}</div>
    {revision && result.status === 'ready' && <div className="overview-copy">
      <ReactMarkdown disallowedElements={['a', 'img']} unwrapDisallowed>{result.content}</ReactMarkdown>
    </div>}
    {revision && result.status === 'failed' && <button className="outline button-small" onClick={() => {
      setResult({status: 'loading'});
      setAttempt(previous => previous + 1);
    }}>Retry notebook summary</button>}
    {!!failedSources.length && <ul className="overview-retries" aria-label="Sources that could not be summarized">
      {failedSources.map(source => <li key={source.id}>
        <span>{source.filename}</span>
        <button className="outline button-small" aria-label={`Retry summary for ${source.filename}`} onClick={() => onRetrySource(source.id)}>Retry source summary</button>
      </li>)}
    </ul>}
  </>;
}
