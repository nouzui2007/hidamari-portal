import type { SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { authMessage } from '../../errors';
import { createKaikeiApi } from './api';
import { EntryForm } from './EntryForm';
import type { Masters } from './types';

type State = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'denied' } | { kind: 'ready'; masters: Masters };

export function KaikeiScreen({ client, userId }: { client: SupabaseClient; userId: string }) {
  const api = useMemo(() => createKaikeiApi(client), [client]);
  const [state, setState] = useState<State>({ kind: 'loading' });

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
  return <EntryForm api={api} masters={state.masters} />;
}
