import type { SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { authMessage, TIMEOUT_MS } from '../errors';
import { KaikeiScreen } from '../features/kaikei/KaikeiScreen';
import { MfaScreen } from './MfaScreen';

type State = 'loading' | 'error' | 'expired' | 'inactive' | 'password' | 'mfa' | 'ready';

interface MyStatus {
  active: boolean;
  must_change_password: boolean;
  mfa_required: boolean;
}

async function loadState(client: SupabaseClient): Promise<State> {
  const { data, error } = await client.rpc('my_status').abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  if (error) return authMessage(error) ? 'expired' : 'error';
  const status = (data as MyStatus[])[0];
  if (!status || !status.active) return 'inactive';
  // パスワード変更の機能がないため、二要素認証の登録より先に案内する
  if (status.must_change_password) return 'password';
  if (status.mfa_required) {
    const aal = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal.error) return 'error';
    if (aal.data.currentLevel !== 'aal2') return 'mfa';
  }
  return 'ready';
}

export function AccountGate({ client, userId }: { client: SupabaseClient; userId: string }) {
  const [state, setState] = useState<State>('loading');
  const [signingOut, setSigningOut] = useState(false);

  // トークンの期限切れと通信断が重なると、完了まで時間がかかる
  async function signOut() {
    setSigningOut(true);
    try {
      await client.auth.signOut({ scope: 'local' });
    } finally {
      setSigningOut(false);
    }
  }

  const check = useCallback(() => {
    setState('loading');
    loadState(client).then(setState, () => setState('error'));
  }, [client]);
  useEffect(check, [check]);

  let body: ReactNode;
  if (state === 'loading') body = <p className="card">読み込み中…</p>;
  else if (state === 'expired')
    body = (
      <main className="card">
        <p role="alert">利用者の状態を確認できませんでした。ログアウトして、ログインし直してください。</p>
      </main>
    );
  else if (state === 'error')
    body = (
      <main className="card">
        <p role="alert">利用者の状態を確認できませんでした。</p>
        <button type="button" onClick={check}>
          もう一度確認する
        </button>
      </main>
    );
  else if (state === 'inactive')
    body = (
      <main className="card">
        <p role="alert">このアカウントは利用できません。管理者に連絡してください。</p>
      </main>
    );
  else if (state === 'password')
    body = (
      <main className="card">
        <p role="alert">パスワード変更が必要。この機能は準備中</p>
      </main>
    );
  else if (state === 'mfa') body = <MfaScreen client={client} onVerified={check} />;
  else body = <KaikeiScreen client={client} userId={userId} />;

  return (
    <>
      <header className="app-header">
        <strong>ひだまり業務システム</strong>
        <button type="button" className="secondary" disabled={signingOut} onClick={() => void signOut()}>
          ログアウト
        </button>
      </header>
      {signingOut && (
        <p role="status" className="card">
          ログアウト中です。完了するまで画面を閉じないでください
        </p>
      )}
      {body}
    </>
  );
}
