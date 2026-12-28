import { describe, expect, it } from 'vitest';
import { masters } from '../../test/fixtures';
import { parseAmount } from './amount';
import { isValidDate, todayInJapan } from './date';
import { buildJournal } from './journal';
import type { FormValues, LineInput } from './types';

const line = (accountId: number, amount: string, businessCategory = 'non_profit'): LineInput => ({
  key: String(Math.random()),
  accountId: String(accountId),
  amount,
  activityId: '',
  businessCategory,
  note: '',
});

const form = (patch: Partial<FormValues>): FormValues => ({
  type: 'expense',
  date: '2027-04-01',
  payment: '1',
  partnerId: '101',
  lines: [line(9, '1000')],
  ...patch,
});

function build(patch: Partial<FormValues>) {
  const result = buildJournal(form(patch), masters.accounts);
  if (!result.ok) throw new Error(result.errors.join());
  return result.lines.map((l) => [l.side, l.account_id, l.amount, l.business_category, l.partner_id]);
}

describe('仕訳の組み立て', () => {
  it('収入・決済済は 口座 / 収益', () => {
    expect(build({ type: 'income', payment: '2', lines: [line(7, '3000', 'common')] })).toEqual([
      ['debit', 2, 3000, 'unassigned', 101],
      ['credit', 7, 3000, 'common', 101],
    ]);
  });

  it('収入・未決済の売上高は売掛金', () => {
    expect(build({ type: 'income', payment: 'unsettled', lines: [line(6, '500', 'profit')] })).toEqual([
      ['debit', 3, 500, 'profit', 101],
      ['credit', 6, 500, 'profit', 101],
    ]);
  });

  it('収入・未決済の売上高以外は未収入金', () => {
    expect(build({ type: 'income', payment: 'unsettled', lines: [line(8, '500')] })[0]).toEqual([
      'debit', 4, 500, 'non_profit', 101,
    ]);
  });

  it('支出・決済済は 費用 / 口座。取引先がなくてもよい', () => {
    expect(build({ partnerId: '' })).toEqual([
      ['debit', 9, 1000, 'non_profit', null],
      ['credit', 1, 1000, 'unassigned', null],
    ]);
  });

  it('支出・未決済は 費用 / 未払金', () => {
    expect(build({ payment: 'unsettled' })[1]).toEqual(['credit', 5, 1000, 'non_profit', 101]);
  });

  it('決済済は区分が混ざっても口座の行は1つ', () => {
    const lines = build({ lines: [line(9, '100', 'profit'), line(10, '200', 'common')] });
    expect(lines.slice(2)).toEqual([['credit', 1, 300, 'unassigned', 101]]);
  });

  it('未決済は区分ごとに債務の行を分け、合計が一致する', () => {
    const lines = build({
      payment: 'unsettled',
      lines: [line(9, '100', 'profit'), line(10, '200', 'common'), line(10, '50', 'profit')],
    });
    expect(lines.filter((l) => l[0] === 'credit')).toEqual([
      ['credit', 5, 150, 'profit', 101],
      ['credit', 5, 200, 'common', 101],
    ]);
  });

  it('収入の未決済は科目と区分の組ごとに分ける', () => {
    const lines = build({
      type: 'income',
      payment: 'unsettled',
      lines: [line(6, '100', 'profit'), line(7, '200', 'profit'), line(8, '300', 'profit')],
    });
    expect(lines.filter((l) => l[0] === 'debit')).toEqual([
      ['debit', 3, 100, 'profit', 101],
      ['debit', 4, 500, 'profit', 101],
    ]);
  });

  it('活動と備考は損益の行に入れる', () => {
    const result = buildJournal(
      form({ lines: [{ ...line(9, '１，０００'), activityId: '201', note: ' 架空の備考 ' }] }),
      masters.accounts,
    );
    expect(result).toMatchObject({
      ok: true,
      total: 1000,
      lines: [
        { amount: 1000, activity_id: 201, note: '架空の備考' },
        { activity_id: null, note: '' },
      ],
    });
  });

  it.each<[string, Partial<FormValues>]>([
    ['未決済で取引先なし', { payment: 'unsettled', partnerId: '' }],
    ['決済口座が未選択', { payment: '' }],
    ['現金預金でない口座', { payment: '3' }],
    ['収支と合わない科目', { lines: [line(6, '100')] }],
    ['区分が未選択', { lines: [line(9, '100', '')] }],
    ['区分が未区分', { lines: [line(9, '100', 'unassigned')] }],
    ['使えない科目', { lines: [line(999, '100')] }],
    ['合計が桁あふれ', { lines: [line(9, '999999999999999'), line(9, '1')] }],
    ['存在しない日付', { date: '2027-02-29' }],
    ['明細なし', { lines: [] }],
  ])('%s は登録しない', (_, patch) => {
    expect(buildJournal(form(patch), masters.accounts).ok).toBe(false);
  });
});

describe('金額の正規化', () => {
  it.each([
    ['1000', 1000],
    ['1,234,567', 1234567],
    ['１２，０００', 12000],
    [' 500 ', 500],
    ['007', 7],
    ['999999999999999', 999999999999999],
  ])('%s は整数にする', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it.each(['', '0', '-1', '+1', '1.5', '1.0', '１．５', '1e3', '0x10', '10²', '1,00', '1 000', '1000000000000000', '千'])(
    '%s は受け付けない',
    (input) => {
      expect(parseAmount(input)).toBeNull();
    },
  );
});

describe('日付', () => {
  it('日本時間の日付を返す', () => {
    expect(todayInJapan(new Date('2027-03-31T14:59:59Z'))).toBe('2027-03-31');
    expect(todayInJapan(new Date('2027-03-31T15:00:00Z'))).toBe('2027-04-01');
  });

  it('実在する日付だけを受け付ける', () => {
    expect(isValidDate('2028-02-29')).toBe(true);
    expect(isValidDate('2027-13-01')).toBe(false);
    expect(isValidDate('')).toBe(false);
  });
});
