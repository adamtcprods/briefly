import { redirect } from 'next/navigation';
import Workspace from '@/components/workspace';
import { embeddingsEnabled } from '@/lib/embedding';
import { authenticated, loadNotebookDetail } from '@/lib/supabase';
import { isUuid } from '@/lib/validation';

export default async function Notebook({ params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticated();
  if (!auth) redirect('/login');
  const { id } = await params;
  let initialDetail = null;
  let initialError = '';
  if (id !== 'new') {
    if (!isUuid(id)) {
      initialError = 'Invalid notebook.';
    } else {
      const { data, error } = await loadNotebookDetail(auth.db, id);
      if (data) initialDetail = data;
      else if (!error) initialError = 'Notebook not found';
    }
  }
  return <Workspace key={id} initialId={id} email={auth.user.email || ''} embeddingsEnabled={embeddingsEnabled()}
    initialDetail={initialDetail} initialError={initialError}/>;
}
