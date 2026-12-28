import { MAX_AMOUNT, parseAmount } from './amount';
import { isValidDate } from './date';
import { BUSINESS_CATEGORIES, type Account, type BusinessCategory, type FormValues, type JournalLine } from './types';

export type BuildResult =
  | { ok: true; lines: JournalLine[]; total: number; partnerId: number | null }
  | { ok: false; errors: string[] };

/** 入力内容を仕訳の明細にする(仕様書4章「画面の操作と仕訳」) */
export function buildJournal(form: FormValues, accounts: Account[]): BuildResult {
  const errors: string[] = [];
  const income = form.type === 'income';
  const byId = new Map(accounts.map((a) => [String(a.id), a]));
  const byCode = new Map(accounts.filter((a) => a.code).map((a) => [a.code, a]));
  const unsettled = form.payment === 'unsettled';
  const partnerId = form.partnerId ? Number(form.partnerId) : null;

  if (!isValidDate(form.date)) errors.push('発生日を入力してください。');
  const cashAccount = byId.get(form.payment);
  if (!unsettled && !cashAccount?.is_cash) errors.push('決済口座または「未決済」を選んでください。');
  if (unsettled && partnerId === null) errors.push('未決済の場合は取引先を選んでください。');
  if (form.lines.length === 0) errors.push('明細を入力してください。');

  const profitLines: JournalLine[] = [];
  form.lines.forEach((input, index) => {
    const label = `${index + 1}行目`;
    const account = byId.get(input.accountId);
    const amount = parseAmount(input.amount);
    const category = BUSINESS_CATEGORIES.find((c) => c.value === input.businessCategory)?.value;
    const accountOk = account?.category === (income ? 'revenue' : 'expense');
    if (!accountOk) errors.push(`${label}: 科目を選んでください。`);
    if (amount === null) errors.push(`${label}: 金額は1円以上の整数で入力してください(15桁まで)。`);
    if (!category) errors.push(`${label}: 事業区分を選んでください。`);
    if (accountOk && amount !== null && category) {
      profitLines.push({
        side: income ? 'credit' : 'debit',
        account_id: account.id,
        amount,
        partner_id: partnerId,
        activity_id: input.activityId ? Number(input.activityId) : null,
        business_category: category,
        note: input.note.trim(),
      });
    }
  });

  const total = profitLines.reduce((sum, line) => sum + line.amount, 0);
  if (total > MAX_AMOUNT) errors.push('合計金額が大きすぎます。');
  if (errors.length > 0) return { ok: false, errors };

  // 相手の行。現金預金は合計で1行。債権債務は科目と事業区分ごとに分ける
  const counterSide = income ? 'debit' : 'credit';
  const counters = new Map<string, JournalLine>();
  for (const line of profitLines) {
    let accountId: number;
    let category: BusinessCategory = 'unassigned';
    if (unsettled) {
      const code = !income
        ? 'accounts_payable'
        : byId.get(String(line.account_id))!.code === 'sales'
          ? 'accounts_receivable'
          : 'other_receivable';
      const counter = byCode.get(code);
      if (!counter) return { ok: false, errors: ['未決済に使う科目が見つかりません。'] };
      accountId = counter.id;
      category = line.business_category;
    } else {
      accountId = cashAccount!.id;
    }
    const key = `${accountId}:${category}`;
    const existing = counters.get(key);
    if (existing) existing.amount += line.amount;
    else
      counters.set(key, {
        side: counterSide,
        account_id: accountId,
        amount: line.amount,
        partner_id: partnerId,
        activity_id: null,
        business_category: category,
        note: '',
      });
  }

  // 借方を先に並べる
  const counterLines = [...counters.values()];
  const lines = income ? [...counterLines, ...profitLines] : [...profitLines, ...counterLines];
  return { ok: true, lines, total, partnerId };
}
