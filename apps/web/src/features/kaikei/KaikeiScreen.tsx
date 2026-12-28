import type { SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { authMessage } from '../../errors';
import { createKaikeiApi } from './api';
import { EntryForm } from './EntryForm';
import { createMasterApi } from './masterApi';
import { MastersScreen } from './masters/MastersScreen';
import type { Masters } from './types';

type State = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'denied' } | { kind: 'ready'; masters: Masters };
type View = 'entry' | 'masters';

export function KaikeiScreen({ client, userId }: { client: SupabaseClient; userId: string }) {
  const api = useMemo(() => createKaikeiApi(client), [client]);
  const masterApi = useMemo(() => createMasterApi(client), [client]);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [view, setView] = useState<View>('entry');
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      if (!(await api.isAccountant(userId))) return setState({ kind: 'denied' });
      setState({ kind: 'ready', masters: await api.loadMasters() });
    } catch (error) {
      setState({ kind: 'error', message: authMessage(error) ?? '会計のデータを読み込めませんでした。' });
    }
  }, [api, userId]);
  useEffect(() => void load(), [load]);

  // マスタを変えた後に選択肢を読み直す。失敗しても取引の登録の入力は残す(画面を作り直さない)
  const refreshMasters = useCallback(async () => {
    try {
      const masters = await api.loadMasters();
      setRefreshError(null);
      setState((current) => (current.kind === 'ready' ? { kind: 'ready', masters } : current));
    } catch (error) {
      setRefreshError(authMessage(error) ?? '取引の登録の選択肢を更新できませんでした。画面を読み直してください。');
    }
  }, [api]);

  if (state.kind === 'loading') return <p className="card">読み込み中…</p>;
  if (state.kind === 'denied')
    return (
      <main className="card">
        <p>取引を登録する権限がありません。</p>
      </main>
    );
  if (state.kind === 'error')
    return (
      <main className="card">
        <p role="alert">{state.message}</p>
        <button type="button" onClick={() => void load()}>
          もう一度読み込む
        </button>
      </main>
    );
  // 取引の登録は画面を切り替えても消さない(入力途中の内容と、二重送信防止のキーを保つ)
  return (
    <>
      <nav className="sub-tabs" aria-label="会計の画面">
        {(['entry', 'masters'] as const).map((key) => (
          <button
            key={key}
            type="button"
            className={view === key ? undefined : 'secondary'}
            aria-pressed={view === key}
            onClick={() => setView(key)}
          >
            {key === 'entry' ? '取引の登録' : 'マスタ管理'}
          </button>
        ))}
      </nav>
      {refreshError && (
        <p role="alert" className="error">
          {refreshError}
        </p>
      )}
      <div hidden={view !== 'entry'}>
        <EntryForm api={api} masters={state.masters} />
      </div>
      {view === 'masters' && <MastersScreen api={masterApi} onChanged={() => void refreshMasters()} />}
    </>
  );
}
