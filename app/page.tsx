import { cache } from 'react';
import type { Metadata } from 'next';
import HeroPage from '@/components/hero-page';
import NotebookDashboard from '@/components/notebook-dashboard';
import { authenticated, listNotebooks } from '@/lib/supabase';

const getAuth = cache(authenticated);

export async function generateMetadata(): Promise<Metadata> {
  const auth = await getAuth();
  if (!auth) {
    return {
      title: 'Briefly — Read with clarity',
      description: 'A quieter place to work with your sources. Collect PDFs, images, audio, and video in private notebooks and trace every answer back to the page.',
    };
  }
  return { title: 'Notebooks | Briefly' };
}

export default async function Home() {
  const auth = await getAuth();
  if (!auth) return <HeroPage/>;

  const { data } = await listNotebooks(auth.db, 'dashboard');
  const notebooks = data?.map(({ id, title, created_at, documents }) => ({
    id, title, created_at, sourceCount: documents[0]?.count ?? 0,
  })) ?? null;
  return <NotebookDashboard notebooks={notebooks} email={auth.user.email ?? ''}/>;
}
