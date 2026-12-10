import { createServerClient, type SetAllCookies } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function proxy(request: NextRequest) {
  const cookies: Parameters<SetAllCookies>[0] = [];
  const headers = new Headers();
  const db = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(items, responseHeaders) {
        for (const item of items) {
          request.cookies.set(item.name, item.value);
          cookies.push(item);
        }
        for (const [name, value] of Object.entries(responseHeaders ?? {})) headers.set(name, value);
      },
    },
  });
  await db.auth.getUser();

  const response = NextResponse.next({ request, headers });
  for (const { name, value, options } of cookies) response.cookies.set(name, value, options);
  return response;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|pdfjs/).*)'] };
