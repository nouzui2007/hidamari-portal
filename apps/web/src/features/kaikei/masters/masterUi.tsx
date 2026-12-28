import type { FormEvent, ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { authMessage } from '../../../errors';
import type { ApiError } from '../api';

export type Notice = { kind: 'success'; text: string } | { kind: 'error'; text: string };

/** DB関数の失敗を利用者向けの日本語にする。内部の英語の文言は出さない */
export function masterErrorMessage(error: ApiError): string {
  const auth = authMessage(error);
  if (auth) return auth;
  // コードがないのは通信の失敗や時間切れ。DB側で反映された可能性がある
  if (!error.code) return '通信に失敗しました。反映されたかどうか分かりません。一覧を読み直して確認してください。';
  if (error.code === '23505') {
    return error.message.includes('partners_profile_id_key')
      ? 'この利用者は、ほかの取引先にすでに紐付いています。'
      : '同じ名称がすでにあります';
  }
  if (/[぀-ヿ一-鿿]/.test(error.message)) return error.message;
  return `保存できませんでした(エラーコード: ${error.code})。`;
}

export interface MasterList<R> {
  state: { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; data: R };
  notice: Notice | null;
  busy: boolean;
  reload: () => Promise<void>;
  /** 書き込みを1件ずつ行う。成功したら一覧を読み直し、取引の登録の選択肢も更新する */
  write: (action: () => Promise<ApiError | null>, successText: string) => Promise<boolean>;
}

/** 一覧の読み込みと書き込みの状態。送信中の二重送信を防ぐ */
export function useMasterList<R>(load: () => Promise<R>, onChanged: () => void): MasterList<R> {
  const [state, setState] = useState<MasterList<R>['state']>({ kind: 'loading' });
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const loadedRef = useRef(false);

  const reload = useCallback(async () => {
    try {
      const data = await load();
      loadedRef.current = true;
      setState({ kind: 'ready', data });
    } catch (error) {
      const message = authMessage(error) ?? '一覧を読み込めませんでした。';
      // 読み込み済みの一覧は残し、読み直しに失敗したことだけ知らせる
      if (loadedRef.current) setNotice({ kind: 'error', text: `${message}表示は前の内容です。` });
      else setState({ kind: 'error', message });
    }
  }, [load]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const write = useCallback(
    async (action: () => Promise<ApiError | null>, successText: string): Promise<boolean> => {
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      try {
        const error = await action();
        if (error) {
          setNotice({ kind: 'error', text: masterErrorMessage(error) });
          // 結果が分からないときは、反映されたかを一覧で確かめられるようにする
          if (!error.code) await reload();
          return false;
        }
        setNotice({ kind: 'success', text: successText });
        await reload();
        onChanged();
        return true;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [reload, onChanged],
  );

  return { state, notice, busy, reload, write };
}

function MasterNotice({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return notice.kind === 'success' ? (
    <p role="status" className="success">
      {notice.text}
    </p>
  ) : (
    <p role="alert" className="error">
      {notice.text}
    </p>
  );
}

/** 読み込み中・失敗・読み込み済みの表示を分ける。送信中は中の入力をすべて無効にする */
export function Loaded<R>({ list, children }: { list: MasterList<R>; children: (data: R) => ReactNode }) {
  const { state } = list;
  if (state.kind === 'loading') return <p className="card">読み込み中…</p>;
  if (state.kind === 'error')
    return (
      <div role="alert" className="error">
        <p>{state.message}</p>
        <button type="button" onClick={() => void list.reload()}>
          もう一度読み込む
        </button>
      </div>
    );
  return (
    <>
      <MasterNotice notice={list.notice} />
      <fieldset className="plain" disabled={list.busy}>
        {children(state.data)}
        {list.busy && <p role="status">保存中…</p>}
      </fieldset>
    </>
  );
}

/** 名称だけを持つ科目・活動・助成金の追加と変更の入力欄 */
export function NameEditor({
  title,
  initialName,
  initialDisabled,
  showDisabled,
  onSave,
  onCancel,
}: {
  title: string;
  initialName: string;
  initialDisabled: boolean;
  showDisabled: boolean;
  onSave: (name: string, isDisabled: boolean) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [isDisabled, setIsDisabled] = useState(initialDisabled);
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (name.trim() === '') return setError('名称を入力してください。');
    setError(null);
    onSave(name.trim(), showDisabled ? isDisabled : false);
  }

  return (
    <form className="editor" onSubmit={submit} noValidate>
      <h3>{title}</h3>
      <label>
        名称
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {showDisabled && (
        <label className="check">
          <input type="checkbox" checked={isDisabled} onChange={(e) => setIsDisabled(e.target.checked)} />
          使用停止
        </label>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="submit">
        <button type="submit">保存</button>
        <button type="button" className="secondary" onClick={onCancel}>
          やめる
        </button>
      </div>
    </form>
  );
}
