export type EntryType = 'income' | 'expense';
export type BusinessCategory = 'profit' | 'non_profit' | 'common' | 'unassigned';

/** 画面で選べる事業区分(損益の行に「未区分」は使えない) */
export const BUSINESS_CATEGORIES = [
  { value: 'profit', label: '収益事業' },
  { value: 'non_profit', label: '非収益事業' },
  { value: 'common', label: '事業共通' },
] as const;

export interface Account {
  id: number;
  code: string | null;
  name: string;
  category: 'asset' | 'liability' | 'net_asset' | 'revenue' | 'expense';
  is_cash: boolean;
}

export interface Named {
  id: number;
  name: string;
}

export interface Masters {
  accounts: Account[];
  partners: Named[];
  activities: Named[];
}

/** 入力中の明細。金額などは入力欄の文字列のまま持つ */
export interface LineInput {
  key: string;
  accountId: string;
  amount: string;
  activityId: string;
  businessCategory: string;
  note: string;
  /** 取引先の前回値で入れた項目(利用者が触るまでは別の取引先の値で置き換えてよい) */
  autoAccount?: boolean;
  autoCategory?: boolean;
}

export interface FormValues {
  type: EntryType;
  date: string;
  /** '' は未選択、'unsettled' は未決済、ほかは現金預金の科目ID */
  payment: string;
  partnerId: string;
  lines: LineInput[];
}

/** accounting.create_entry の p_lines の1行 */
export interface JournalLine {
  side: 'debit' | 'credit';
  account_id: number;
  amount: number;
  partner_id: number | null;
  activity_id: number | null;
  business_category: BusinessCategory;
  note: string;
}
