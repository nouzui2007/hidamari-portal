/** DB関数が受け付ける上限(15桁)。JavaScriptの整数の安全な範囲に収まる */
export const MAX_AMOUNT = 999_999_999_999_999;

/**
 * 入力欄の文字列を円の正の整数にする。できなければ null。
 * 全角の数字とカンマ、3桁区切り、前後の空白は受け付ける。小数、指数表記、符号は受け付けない。
 */
export function parseAmount(input: string): number | null {
  const text = input
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/，/g, ',');
  if (!/^(\d+|\d{1,3}(,\d{3})+)$/.test(text)) return null;
  const digits = text.replace(/,/g, '').replace(/^0+/, '');
  if (digits === '' || digits.length > 15) return null;
  return Number(digits);
}

export function formatYen(amount: number): string {
  return `${amount.toLocaleString('ja-JP')}円`;
}
