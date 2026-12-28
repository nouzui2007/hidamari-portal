// 本物の supabase-js に差し替えの fetch を渡す。すべて架空のデータ
import { createClient } from '@supabase/supabase-js';
import { masters } from './fixtures';

export interface Call {
  method: string;
  path: string;
  params: URLSearchParams;
  body: any;
  signal: AbortSignal | null;
}

/** 偽のDBの伝票。検索条件どおりに絞り込んで返す */
export interface FakeEntry {
  id: number;
  entry_number: number;
  entry_date: string;
  status: 'active' | 'cancelled';
  idempotency_key: string;
  journal_lines: {
    line_no: number;
    side: 'debit' | 'credit';
    account_id: number;
    amount: number;
    partner_id: number | null;
    activity_id: number | null;
    business_category: string;
    note: string;
  }[];
}

/** 使用停止の科目として扱うID(画面の科目一覧には出ない) */
export const DISABLED_ACCOUNT_ID = 99;

export interface FakeOptions {
  status?: { active: boolean; must_change_password: boolean; mfa_required: boolean };
  roles?: string[];
  factors?: { id: string; factor_type: 'totp'; status: 'verified' | 'unverified' }[];
  entries?: FakeEntry[];
  /** 既定の応答を置き換える。undefined を返すと既定の応答 */
  handle?: (call: Call) => Response | undefined;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const base64 = (value: object) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

function accountValue(accountId: number, column: string): unknown {
  if (column === 'is_disabled') return accountId === DISABLED_ACCOUNT_ID;
  if (column === 'category')
    return accountId === DISABLED_ACCOUNT_ID ? 'expense' : masters.accounts.find((a) => a.id === accountId)?.category;
  throw new Error(`未対応の条件: accounts.${column}`);
}

/** journal_entries への GET。画面が使う条件だけを解釈し、知らない条件は失敗にする */
function queryEntries(entries: FakeEntry[], params: URLSearchParams): Response {
  const select = params.get('select') ?? '';
  let rows = entries.map((e) => ({ ...e, journal_lines: [...e.journal_lines] }));
  let order: string[] = [];
  let offset = 0;
  let limit = Infinity;
  for (const [name, raw] of params) {
    const value = raw.replace(/^eq\./, '');
    const matches = (actual: unknown) => String(actual) === value;
    if (name === 'select') continue;
    else if (name === 'order') order = raw.split(',');
    else if (name === 'offset') offset = Number(raw);
    else if (name === 'limit') limit = Number(raw);
    else if (!raw.startsWith('eq.')) throw new Error(`未対応の条件: ${name}=${raw}`);
    else if (name === 'status' || name === 'entry_date' || name === 'idempotency_key')
      rows = rows.filter((e) => matches(e[name]));
    else if (name.startsWith('journal_lines.')) {
      const column = name.slice('journal_lines.'.length);
      for (const row of rows)
        row.journal_lines = row.journal_lines.filter((l) =>
          column.startsWith('accounts.')
            ? matches(accountValue(l.account_id, column.slice('accounts.'.length)))
            : matches(l[column as keyof typeof l]),
        );
      // !inner がなければ、本物と同じく伝票は残る
      if (select.includes('journal_lines!inner')) rows = rows.filter((e) => e.journal_lines.length > 0);
    } else throw new Error(`未対応の条件: ${name}`);
  }
  rows.sort((a, b) => {
    for (const term of order) {
      const [column, direction] = term.split('.') as [keyof FakeEntry, string];
      if (a[column] !== b[column]) return (a[column]! < b[column]! ? -1 : 1) * (direction === 'desc' ? -1 : 1);
    }
    return 0;
  });
  return json(rows.slice(offset, offset + limit));
}

export function fakeSupabase(options: FakeOptions = {}) {
  const calls: Call[] = [];
  // id と factors はテストの途中で書き換えてよい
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
    if (path.startsWith('/auth/v1/factors/') && call.method === 'DELETE') return json({ id: path.split('/').pop() });
    if (path.endsWith('/challenge')) return json({ id: 'challenge-1', type: 'totp', expires_at: 0 });
    if (path.endsWith('/verify')) return json(session('aal2'));
    if (path === '/rest/v1/rpc/my_status')
      return json([options.status ?? { active: true, must_change_password: false, mfa_required: false }]);
    if (path === '/rest/v1/member_roles') return json((options.roles ?? ['accountant']).map((role) => ({ role })));
    const table = path.slice('/rest/v1/'.length) as keyof typeof masters;
    if (table in masters) return json(params.get('offset') === '0' ? masters[table] : []);
    if (path === '/rest/v1/journal_entries') return queryEntries(options.entries ?? [], params);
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
      signal: init?.signal ?? null,
    };
    calls.push(call);
    return respond(call);
  };

  const client = createClient('http://supabase.test', 'anon-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch },
  });
  return { client, calls, user };
}
