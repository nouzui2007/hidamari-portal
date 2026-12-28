/** DBへの問い合わせの時間切れ */
export const TIMEOUT_MS = 30_000;

/** 権限なし(42501)と、ログインの期限切れ・無効(PGRST301, PGRST303)なら案内文を返す */
export function authMessage(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === '42501') return 'この操作の権限がありません。ログインし直してください。';
  if (code === 'PGRST301' || code === 'PGRST303') return 'ログインの有効期限が切れました。ログインし直してください。';
  return null;
}
