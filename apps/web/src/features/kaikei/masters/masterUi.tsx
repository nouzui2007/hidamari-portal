import type { FormEvent, ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { authMessage } from '../../../errors';
import type { ApiError } from '../api';

export type Notice = { kind: 'success'; text: string } | { kind: 'error'; text: string };

/** 書き込みの結果。stale は保存前の確認で、ほかで変更されていたこと */
export type Outcome = 'saved' | 'failed' | 'stale' | 'busy' | 'unknown' | 'duplicate';

export const STALE_TEXT = 'ほかで変更されています。開き直してください。';

/** DB関数の失敗を利用者向けの日本語にする。内部の英語の文言は出さない */
export function masterErrorMessage(error: ApiError): string {
  const auth = authMessage(error);
  if (auth) return auth;
  // コードがないのは通信の失敗や時間切れ。DB側で反映された可能性がある
  if (!error.code) return '通信に失敗しました。反映されたかどうか分かりません。下の一覧で確認してください。';
  if (error.code === '23505') {
    if (error.message.includes('partners_profile_id_key')) return 'この利用者は、ほかの取引先にすでに紐付いています。';
    if (error.message.includes('fiscal_years_year_key')) return 'その年度はすでに作成されています';
    return '同じ名称がすでにあります';
  }
  if (/[぀-ヿ一-鿿]/.test(error.message)) return error.message;
  return `保存できませんでした(エラーコード: ${error.code})。`;
}

export interface WriteArgs<T extends { id: number }> {
  /** 保存の直前に最新の行を取り直し、開いたときの行と違えば保存しない */
  guard?: { fetchRows: () => Promise<T[]>; row: T };
  /** 保存の直前に取り直し、条件に当たれば保存せず duplicate を返す。取り直せなければ保存しない */
  precheck?: { fetchRows: () => Promise<T[]>; exists: (rows: T[]) => boolean; duplicateText: string; failText: string };
  action: () => Promise<ApiError | null>;
  successText: string;
}

export interface MasterList<R> {
  state: { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; data: R };
  notice: Notice | null;
  setNotice: (notice: Notice | null) => void;
  busy: boolean;
  /** 一覧が読み直せず、表示が古いかもしれない */
  listStale: boolean;
  /** 一覧を読み直す。失敗は戻り値で返す(表示は呼び出し側が決める) */
  reload: () => Promise<boolean>;
  /** 画面の操作のための最新の取得。失敗なら案内を出して null(failText で文言を変えられる) */
  fetchFresh: <T>(fetch: () => Promise<T>, failText?: string) => Promise<T | null>;
  write: <T extends { id: number }>(args: WriteArgs<T>) => Promise<Outcome>;
}

interface Options {
  onChanged: () => void;
  onBusyChange?: (busy: boolean) => void;
}

/** 一覧の読み込みと書き込みの状態。送信中は二重に送らず、親にも知らせる */
export function useMasterList<R>(load: () => Promise<R>, { onChanged, onBusyChange }: Options): MasterList<R> {
  const [state, setState] = useState<MasterList<R>['state']>({ kind: 'loading' });
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [listStale, setListStale] = useState(false);
  const busyRef = useRef(false);
  const loadedRef = useRef(false);

  const reload = useCallback(async (): Promise<boolean> => {
    try {
      const data = await load();
      loadedRef.current = true;
      setListStale(false);
      setState({ kind: 'ready', data });
      return true;
    } catch (error) {
      // 読み込み済みの一覧は残す。読み込めなかったことは戻り値で呼び出し側に任せる
      if (!loadedRef.current) setState({ kind: 'error', message: authMessage(error) ?? '一覧を読み込めませんでした。' });
      else setListStale(true);
      return false;
    }
  }, [load]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const fetchFresh = useCallback(async <T,>(fetch: () => Promise<T>, failText?: string): Promise<T | null> => {
    try {
      return await fetch();
    } catch (error) {
      setNotice({ kind: 'error', text: authMessage(error) ?? failText ?? '最新の内容を取得できませんでした。保存していません。' });
      return null;
    }
  }, []);

  const write = useCallback(
    async <T extends { id: number }>({ guard, precheck, action, successText }: WriteArgs<T>): Promise<Outcome> => {
      if (busyRef.current) return 'busy';
      busyRef.current = true;
      setBusy(true);
      onBusyChange?.(true);
      try {
        if (guard) {
          const rows = await fetchFresh(guard.fetchRows);
          if (!rows) return 'failed';
          const current = rows.find((r) => r.id === guard.row.id);
          if (!current || JSON.stringify(current) !== JSON.stringify(guard.row)) {
            const reloaded = await reload();
            setNotice({ kind: 'error', text: reloaded ? STALE_TEXT : `${STALE_TEXT}一覧を読み直せませんでした。` });
            // 表示が古いかもしれないので、取引の登録の選択肢も読み直す
            onChanged();
            return 'stale';
          }
        }
        if (precheck) {
          const rows = await fetchFresh(precheck.fetchRows, precheck.failText);
          if (!rows) return 'failed';
          if (precheck.exists(rows)) {
            const reloaded = await reload();
            setNotice({ kind: 'error', text: reloaded ? precheck.duplicateText : `${precheck.duplicateText}一覧を読み直せませんでした。` });
            onChanged();
            return 'duplicate';
          }
        }
        const error = await action();
        if (error) {
          const text = masterErrorMessage(error);
          // 失敗のときも一覧を読み直す(年度の重複など、画面の表示と食い違うことがあるため)
          const reloaded = await reload();
          setNotice({ kind: 'error', text: reloaded ? text : `${text}一覧を読み直せませんでした。` });
          // 結果が分からないときは、取引の登録の選択肢も読み直して反映を確かめる
          if (!error.code) {
            onChanged();
            return 'unknown';
          }
          return 'failed';
        }
        const reloaded = await reload();
        onChanged();
        setNotice({ kind: 'success', text: reloaded ? successText : `${successText}一覧を読み直せませんでした。` });
        return 'saved';
      } finally {
        busyRef.current = false;
        setBusy(false);
        onBusyChange?.(false);
      }
    },
    [fetchFresh, reload, onChanged, onBusyChange],
  );

  return { state, notice, setNotice, busy, listStale, reload, fetchFresh, write };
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
      {list.listStale && (
        <p className="hint">
          一覧を読み直せていません。表示は前の内容です。{' '}
          <button type="button" className="secondary" onClick={() => void list.reload()}>
            一覧を再取得
          </button>
        </p>
      )}
      <fieldset className="plain" disabled={list.busy}>
        {children(state.data)}
        {list.busy && <p role="status">保存中…</p>}
      </fieldset>
    </>
  );
}

/** 開いている編集。key は開き直すたびに変わり、入力の初期値を作り直す */
export interface Editing<T> {
  id: number | null;
  row: T | null;
  key: number;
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
