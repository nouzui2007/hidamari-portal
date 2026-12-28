import type { SupabaseClient } from '@supabase/supabase-js';
import { useState, type FormEvent } from 'react';

export function LoginForm({ client }: { client: SupabaseClient }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const { error: failure } = await client.auth.signInWithPassword({ email, password });
    if (failure) {
      setError(
        failure.status === 400
          ? 'メールアドレスまたはパスワードが違います。'
          : 'ログインできませんでした。時間をおいて、もう一度お試しください。',
      );
      setBusy(false);
    }
  }

  return (
    <main className="card">
      <h1>ひだまり業務システム</h1>
      <form onSubmit={submit}>
        <label>
          メールアドレス
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          パスワード
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>
          ログイン
        </button>
      </form>
    </main>
  );
}
