import type { SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

type Factor =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'none' }
  | { kind: 'enrolling'; id: string; qr: string; secret: string }
  | { kind: 'verified'; id: string };

export function MfaScreen({ client, onVerified }: { client: SupabaseClient; onVerified: () => void }) {
  const [factor, setFactor] = useState<Factor>({ kind: 'loading' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const listTotp = useCallback(async () => {
    const { data, error: failure } = await client.auth.mfa.listFactors();
    return failure ? null : data.all.filter((f) => f.factor_type === 'totp');
  }, [client]);

  const load = useCallback(async () => {
    setFactor({ kind: 'loading' });
    const totp = await listTotp();
    if (!totp) return setFactor({ kind: 'error' });
    const verified = totp.find((f) => f.status === 'verified');
    setFactor(verified ? { kind: 'verified', id: verified.id } : { kind: 'none' });
  }, [listTotp]);
  useEffect(() => void load(), [load]);

  async function enroll() {
    setBusy(true);
    setError('');
    const failed = '二要素認証の登録を始められませんでした。もう一度お試しください。';
    // 途中でやめた登録や、応答が届かなかった登録が残っていると登録し直せない。押すたびに調べ直す
    const totp = await listTotp();
    const verified = totp?.find((f) => f.status === 'verified');
    if (!totp) setError(failed);
    else if (verified) setFactor({ kind: 'verified', id: verified.id });
    else {
      for (const { id } of totp) await client.auth.mfa.unenroll({ factorId: id });
      const { data, error: failure } = await client.auth.mfa.enroll({ factorType: 'totp' });
      if (failure) setError(failed);
      else setFactor({ kind: 'enrolling', id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    }
    setBusy(false);
  }

  async function verify(event: FormEvent, factorId: string) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const normalized = code.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\s/g, '');
    const { error: failure } = await client.auth.mfa.challengeAndVerify({ factorId, code: normalized });
    setBusy(false);
    if (failure) setError('確認できませんでした。認証コードを確かめて、もう一度入力してください。');
    else onVerified();
  }

  return (
    <main className="card">
      <h1>二要素認証</h1>
      {factor.kind === 'loading' && <p>読み込み中…</p>}
      {factor.kind === 'error' && (
        <>
          <p role="alert">二要素認証の状態を確認できませんでした。</p>
          <button type="button" onClick={() => void load()}>
            もう一度確認する
          </button>
        </>
      )}
      {factor.kind === 'none' && (
        <>
          <p>この権限では二要素認証が必須です。認証アプリを用意してください。</p>
          <button type="button" disabled={busy} onClick={() => void enroll()}>
            認証アプリを登録する
          </button>
        </>
      )}
      {factor.kind === 'enrolling' && (
        <>
          <p>認証アプリでQRコードを読み取り、表示された6桁のコードを入力してください。</p>
          <img className="qr" src={factor.qr} alt="二要素認証の登録用QRコード" />
          <p>
            読み取れない場合の秘密鍵: <code>{factor.secret}</code>
          </p>
        </>
      )}
      {(factor.kind === 'enrolling' || factor.kind === 'verified') && (
        <form onSubmit={(e) => void verify(e, factor.id)}>
          <label>
            認証コード(6桁)
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <button type="submit" disabled={busy}>
            確認する
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
