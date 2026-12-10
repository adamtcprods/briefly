import { expect, spyOn, test } from 'bun:test';
import { NextRequest } from 'next/server';
import { proxy } from '../proxy';

const url = 'https://fixture.supabase.invalid';
const cookieName = 'sb-fixture-auth-token';
const user = { id: 'fixture-user', aud: 'authenticated' };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function session(expiration: number) {
  const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user.id, exp: expiration })}.Zml4dHVyZQ`;
  return { access_token: token, refresh_token: 'fixture-refresh', token_type: 'bearer', expires_at: expiration, expires_in: 3600, user };
}

test('the auth proxy forwards refreshed cookies and prevents caching the response', async () => {
  const env = { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'fixture-key' };
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  const now = Math.floor(Date.now() / 1000);
  const expired = session(now - 60);
  const refreshed = session(now + 3600);
  const mockFetch = Object.assign(async (...args: Parameters<typeof globalThis.fetch>) => {
    const request = new Request(...args);
    if (request.url === `${url}/auth/v1/token?grant_type=refresh_token`) return Response.json(refreshed);
    if (request.url === `${url}/auth/v1/user`) {
      expect(request.headers.get('authorization')).toBe(`Bearer ${refreshed.access_token}`);
      return Response.json(user);
    }
    throw new Error(`Unexpected auth request: ${request.url}`);
  }, { preconnect: globalThis.fetch.preconnect });
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(mockFetch);

  try {
    const request = new NextRequest('http://localhost/notebooks/example', {
      headers: { cookie: `${cookieName}=base64-${encode(expired)}` },
    });
    const response = await proxy(request);
    const cookie = response.cookies.get(cookieName);
    expect(cookie?.value).toBe(`base64-${encode(refreshed)}`);
    expect(response.headers.get('x-middleware-request-cookie')).toBe(`${cookieName}=${cookie?.value}`);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('expires')).toBe('0');
    expect(response.headers.get('pragma')).toBe('no-cache');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    fetch.mockRestore();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
