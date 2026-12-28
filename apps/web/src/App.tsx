import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';
import { AccountGate } from './auth/AccountGate';
import { LoginForm } from './auth/LoginForm';

export function App({ client }: { client: SupabaseClient }) {
  // undefined は確認中
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    // このコールバックの中では supabase の関数を呼ばない(認証のロックで停止する)
    const { data } = client.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, [client]);

  if (session === undefined) return <p className="card">読み込み中…</p>;
  if (session === null) return <LoginForm client={client} />;
  // 利用者が替わったら画面の状態を作り直す。トークン更新では作り直さない
  return <AccountGate key={session.user.id} client={client} userId={session.user.id} />;
}
