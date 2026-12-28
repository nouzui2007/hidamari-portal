// すべて架空のデータ
import type { Account, Masters } from '../features/kaikei/types';

const account = (id: number, code: string, name: string, category: Account['category'], is_cash = false): Account => ({
  id,
  code,
  name,
  category,
  is_cash,
});

export const masters: Masters = {
  accounts: [
    account(1, 'cash', '現金', 'asset', true),
    account(2, 'bank_1', '普通預金(口座1)', 'asset', true),
    account(3, 'accounts_receivable', '売掛金', 'asset'),
    account(4, 'other_receivable', '未収入金', 'asset'),
    account(5, 'accounts_payable', '未払金', 'liability'),
    account(6, 'sales', '売上高', 'revenue'),
    account(7, 'membership_fees', '受取会費', 'revenue'),
    account(8, 'misc_income', '雑収入', 'revenue'),
    account(9, 'supplies', '消耗品費', 'expense'),
    account(10, 'travel', '旅費交通費', 'expense'),
  ],
  partners: [
    { id: 101, name: '架空商店' },
    { id: 102, name: 'テスト太郎' },
  ],
  activities: [{ id: 201, name: '架空講座' }],
};
