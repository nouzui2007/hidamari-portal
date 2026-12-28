// 本物の supabase-js に差し替えの fetch を渡す。すべて架空のデータ
import { createClient } from '@supabase/supabase-js';
import { masters } from './fixtures';

export interface Call {
  method: string;
  path: string;
  params: URLSearchParams;
  body: any;
}

export interface FakeOptions {
  status?: { active: boolean; must_change_password: boolean; mfa_required: boolean };
  roles?: string[];
  factors?: { id: string; factor_type: 'totp'; status: 'verified' | 'unverified' }[];
  /** 既定の応答を置き換える。undefined を返すと既定の応答 */
  handle?: (call: Call) => Response | undefined;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const base64 = (value: object) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

export function fakeSupabase(options: FakeOptions = {}) {
  const calls: Call[] = [];
  const user = { id: 'user-1', aud: 'authenticated', email: 'test@example.com', factors: options.factors ?? [] };
  const session = (aal: string) => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = `${base64({ alg: 'HS256', typ: 'JWT' })}.${base64({ sub: user.id, aal, exp, amr: [] })}.c2ln`;
    return { access_token: token, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user };
  };

  const respond = (call: Call): Response => {
    const custom = options.handle?.(call);
    if (custom) return custom;
    const { path, params } = call;
    if (path === '/auth/v1/token') return json(session('aal1'));
    if (path === '/auth/v1/user') return json(user);
    if (path === '/auth/v1/logout') return new Response(null, { status: 204 });
    if (path === '/auth/v1/factors')
      return json({ id: 'factor-new', type: 'totp', totp: { qr_code: '<svg/>', secret: 'FAKESECRET', uri: 'otpauth://x' } });
    if (path.endsWith('/challenge')) return json({ id: 'challenge-1', type: 'totp', expires_at: 0 });
    if (path.endsWith('/verify')) return json(session('aal2'));
    if (path === '/rest/v1/rpc/my_status')
      return json([options.status ?? { active: true, must_change_password: false, mfa_required: false }]);
    if (path === '/rest/v1/member_roles') return json((options.roles ?? ['accountant']).map((role) => ({ role })));
    const table = path.slice('/rest/v1/'.length) as keyof typeof masters;
    if (table in masters) return json(params.get('offset') === '0' ? masters[table] : []);
    if (path === '/rest/v1/journal_entries') return json([]);
    if (path === '/rest/v1/rpc/create_entry') return json(1);
    return json({ message: `unexpected ${path}`, code: 'TEST' }, 404);
  };

  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      params: url.searchParams,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  };

  const client = createClient('http://supabase.test', 'anon-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch },
  });
  return { client, calls };
}
