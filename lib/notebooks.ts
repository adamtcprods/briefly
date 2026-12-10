export type NotebookSummary = { id: string; title: string; created_at: string };
export type NotebookSort = 'title' | 'newest' | 'oldest';

const titleOrder = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

export function sortNotebooks<T extends NotebookSummary>(notebooks: T[], sort: NotebookSort): T[] {
  return [...notebooks].sort((a, b) => {
    if (sort === 'title') return titleOrder.compare(a.title, b.title) || a.id.localeCompare(b.id);
    const dateOrder = Date.parse(a.created_at) - Date.parse(b.created_at);
    return (sort === 'oldest' ? dateOrder : -dateOrder) || a.id.localeCompare(b.id);
  });
}

export function filterNotebooks<T extends { title: string }>(notebooks: T[], query: string) {
  const term = query.trim().toLowerCase();
  return term ? notebooks.filter(notebook => notebook.title.toLowerCase().includes(term)) : notebooks;
}

async function notebookRequest(path: string, options: RequestInit, failureMessage: string) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || failureMessage);
  }
  return response;
}

function titleRequest(method: 'POST' | 'PATCH', title: string): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) };
}

export async function createNotebook(title: string): Promise<NotebookSummary> {
  const message = 'Could not create notebook. Try again.';
  const response = await notebookRequest('/api/notebooks', titleRequest('POST', title), message);
  const data = await response.json().catch(() => null);
  if (!data?.id) throw new Error(message);
  return data;
}

export async function renameNotebook(id: string, title: string) {
  await notebookRequest(`/api/notebooks/${id}`, titleRequest('PATCH', title), 'Could not save title. Try again.');
}

export async function deleteNotebook(id: string) {
  await notebookRequest(`/api/notebooks/${id}`, { method: 'DELETE' }, 'Could not delete notebook. Try again.');
}
