import type { SupabaseClient } from '@supabase/supabase-js';
import { TIMEOUT_MS } from '../../errors';
import type { BusinessCategory, EntryType, JournalLine, Masters } from './types';

const PAGE_SIZE = 1000;

export interface ApiError {
  code: string;
  message: string;
}

export interface SavedEntry {
  id: number;
  entry_number: number;
  entry_date: string;
  status: string;
  lines: JournalLine[];
}

export interface SameDayEntry {
  id: number;
  entry_number: number;
  idempotency_key: string | null;
  journal_lines: { side: string; amount: number; partner_id: number | null }[];
}

type Page<T> = PromiseLike<{ data: T[] | null; error: ApiError | null }>;

/** APIの1回の行数上限を超えても全件取る。上限が PAGE_SIZE より小さくても漏れないよう、空になるまで読む */
export async function fetchAll<T>(page: (from: number, to: number) => Page<T>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data || data.length === 0) return rows;
    rows.push(...data);
  }
}

const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

export function createKaikeiApi(client: SupabaseClient) {
  const db = () => client.schema('accounting');

  return {
    async isAccountant(userId: string): Promise<boolean> {
      const { data, error } = await db()
        .from('member_roles')
        .select('role')
        .eq('user_id', userId)
        .eq('role', 'accountant')
        .abortSignal(timeout());
      if (error) throw error;
      return data.length > 0;
    },

    async loadMasters(): Promise<Masters> {
      const [accounts, partners, activities] = await Promise.all([
        fetchAll<Masters['accounts'][number]>((from, to) =>
          db()
            .from('accounts')
            .select('id, code, name, category, is_cash')
            .eq('is_disabled', false)
            .order('id')
            .range(from, to)
            .abortSignal(timeout()),
        ),
        fetchAll<Masters['partners'][number]>((from, to) =>
          db().from('partners').select('id, name').order('name').order('id').range(from, to).abortSignal(timeout()),
        ),
        fetchAll<Masters['activities'][number]>((from, to) =>
          db()
            .from('activities')
            .select('id, name')
            .eq('is_disabled', false)
            .order('id')
            .range(from, to)
            .abortSignal(timeout()),
        ),
      ]);
      return { accounts, partners, activities };
    },

    /** この取引先の直近の有効な伝票から、収入・支出の種類が同じ行の科目と事業区分を返す */
    async lastUsed(partnerId: number, type: EntryType) {
      const { data, error } = await db()
        .from('journal_entries')
        .select('id, journal_lines!inner(line_no, account_id, business_category, accounts!inner(category, is_disabled))')
        .eq('status', 'active')
        .eq('journal_lines.partner_id', partnerId)
        .eq('journal_lines.accounts.category', type === 'income' ? 'revenue' : 'expense')
        .eq('journal_lines.accounts.is_disabled', false)
        .order('entry_date', { ascending: false })
        .order('id', { ascending: false })
        .limit(1)
        .abortSignal(timeout());
      if (error) throw error;
      const lines = (data[0]?.journal_lines ?? []) as unknown as {
        line_no: number;
        account_id: number;
        business_category: BusinessCategory;
      }[];
      return [...lines].sort((a, b) => a.line_no - b.line_no)[0] ?? null;
    },

    listSameDay(date: string): Promise<SameDayEntry[]> {
      return fetchAll<SameDayEntry>((from, to) =>
        db()
          .from('journal_entries')
          .select('id, entry_number, idempotency_key, journal_lines(side, amount, partner_id)')
          .eq('entry_date', date)
          .eq('status', 'active')
          .order('id')
          .range(from, to)
          .abortSignal(timeout()),
      );
    },

    async findByKey(key: string): Promise<SavedEntry | null> {
      const { data, error } = await db()
        .from('journal_entries')
        .select(
          'id, entry_number, entry_date, status, journal_lines(line_no, side, account_id, amount, partner_id, activity_id, business_category, note)',
        )
        .eq('idempotency_key', key)
        .abortSignal(timeout())
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const { journal_lines, ...entry } = data;
      const sorted = [...(journal_lines as (JournalLine & { line_no: number })[])].sort((a, b) => a.line_no - b.line_no);
      return { ...entry, lines: sorted.map(({ line_no: _, ...line }) => line) } as SavedEntry;
    },

    async createEntry(key: string, date: string, lines: JournalLine[]): Promise<ApiError | null> {
      const { error } = await db()
        .rpc('create_entry', { p_key: key, p_date: date, p_lines: lines })
        .abortSignal(timeout());
      return error;
    },
  };
}

export type KaikeiApi = ReturnType<typeof createKaikeiApi>;
