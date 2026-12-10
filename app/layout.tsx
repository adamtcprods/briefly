import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = { title: 'Briefly', description: 'A quieter place to work with your sources.' };
const applyTheme = `try{var t=localStorage.getItem('briefly-theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch{}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: applyTheme }}/></head><body>{children}</body></html>;
}
