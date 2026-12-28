import type { SupabaseClient } from '@supabase/supabase-js';
import { TIMEOUT_MS } from '../../errors';
import type { ApiError } from './api';
import { fetchAll } from './api';
import type { Account } from './types';

const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

export type AccountCategory = Account['category'];

export interface MasterAccount {
  id: number;
  code: string | null;
  name: string;
  category: AccountCategory;
  is_cash: boolean;
  is_reconcilable: boolean;
  is_disabled: boolean;
}

export interface FiscalYear {
  id: number;
  year: number;
  start_date: string;
  end_date: string;
  status: 'open' | 'closed';
}

export interface MasterActivity {
  id: number;
  name: string;
  is_disabled: boolean;
}

export interface MasterGrant {
  id: number;
  name: string;
}

export interface MasterPartner {
  id: number;
  name: string;
  kind: 'business' | 'individual';
  aliases: string[];
  member_id: number | null;
  profile_id: string | null;
}

export interface UserName {
  id: string;
  display_name: string;
}

export interface AccountInput {
  name: string;
  category: AccountCategory;
  is_cash: boolean;
  is_reconcilable: boolean;
}

export interface PartnerInput {
  name: string;
  kind: 'business' | 'individual';
  aliases: string[];
  /** 更新では既存の値を渡す。画面では会員を変えない */
  member_id: number | null;
  profile_id: string | null;
}

/** マスタ管理の読み取り(全件)と書き込み(DB関数)。エラーは api.ts と同じ ApiError で返す */
export function createMasterApi(client: SupabaseClient) {
  const db = () => client.schema('accounting');

  // 書き込みの関数は戻り値を使わない。エラーだけを返す
  const call = async (fn: string, args: Record<string, unknown>): Promise<ApiError | null> => {
    const { error } = await db().rpc(fn, args).abortSignal(timeout());
    return error;
  };

  return {
    listFiscalYears(): Promise<FiscalYear[]> {
      return fetchAll<FiscalYear>((from, to) =>
        db()
          .from('fiscal_years')
          .select('id, year, start_date, end_date, status')
          .order('year')
          .range(from, to)
          .abortSignal(timeout()),
      );
    },

    createFiscalYear(year: number): Promise<ApiError | null> {
      return call('create_fiscal_year', { p_year: year });
    },

    listAccounts(): Promise<MasterAccount[]> {
      return fetchAll<MasterAccount>((from, to) =>
        db()
          .from('accounts')
          .select('id, code, name, category, is_cash, is_reconcilable, is_disabled')
          .order('id')
          .range(from, to)
          .abortSignal(timeout()),
      );
    },

    createAccount(input: AccountInput): Promise<ApiError | null> {
      return call('create_account', {
        p_name: input.name,
        p_category: input.category,
        p_is_cash: input.is_cash,
        p_is_reconcilable: input.is_reconcilable,
      });
    },

    updateAccount(id: number, input: AccountInput & { is_disabled: boolean }): Promise<ApiError | null> {
      return call('update_account', {
        p_id: id,
        p_name: input.name,
        p_category: input.category,
        p_is_cash: input.is_cash,
        p_is_reconcilable: input.is_reconcilable,
        p_is_disabled: input.is_disabled,
      });
    },

    listActivities(): Promise<MasterActivity[]> {
      return fetchAll<MasterActivity>((from, to) =>
        db()
          .from('activities')
          .select('id, name, is_disabled')
          .order('id')
          .range(from, to)
          .abortSignal(timeout()),
      );
    },

    createActivity(name: string): Promise<ApiError | null> {
      return call('create_activity', { p_name: name });
    },

    updateActivity(id: number, name: string, isDisabled: boolean): Promise<ApiError | null> {
      return call('update_activity', { p_id: id, p_name: name, p_is_disabled: isDisabled });
    },

    listGrants(): Promise<MasterGrant[]> {
      return fetchAll<MasterGrant>((from, to) =>
        db().from('grants').select('id, name').order('id').range(from, to).abortSignal(timeout()),
      );
    },

    createGrant(name: string): Promise<ApiError | null> {
      return call('create_grant', { p_name: name });
    },

    updateGrant(id: number, name: string): Promise<ApiError | null> {
      return call('update_grant', { p_id: id, p_name: name });
    },

    listPartners(): Promise<MasterPartner[]> {
      return fetchAll<MasterPartner>((from, to) =>
        db()
          .from('partners')
          .select('id, name, kind, aliases, member_id, profile_id')
          .order('name')
          .order('id')
          .range(from, to)
          .abortSignal(timeout()),
      );
    },

    createPartner(input: PartnerInput): Promise<ApiError | null> {
      return call('create_partner', {
        p_name: input.name,
        p_kind: input.kind,
        p_aliases: input.aliases,
        p_member_id: input.member_id,
        p_profile_id: input.profile_id,
      });
    },

    updatePartner(id: number, input: PartnerInput): Promise<ApiError | null> {
      return call('update_partner', {
        p_id: id,
        p_name: input.name,
        p_kind: input.kind,
        p_aliases: input.aliases,
        p_member_id: input.member_id,
        p_profile_id: input.profile_id,
      });
    },

    /** 個人の取引先に紐付ける利用者の一覧 */
    listUserNames(): Promise<UserName[]> {
      return fetchAll<UserName>((from, to) =>
        db().rpc('list_user_names').range(from, to).abortSignal(timeout()),
      );
    },
  };
}

export type MasterApi = ReturnType<typeof createMasterApi>;
