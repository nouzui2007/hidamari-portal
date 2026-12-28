import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authMessage } from '../../errors';
import { formatYen, parseAmount } from './amount';
import type { ApiError, KaikeiApi, SavedEntry, SameDayEntry } from './api';
import { todayInJapan } from './date';
import { buildJournal } from './journal';
import { BUSINESS_CATEGORIES, type EntryType, type FormValues, type JournalLine, type LineInput, type Masters } from './types';

const emptyLine = (): LineInput => ({
  key: crypto.randomUUID(),
  accountId: '',
  amount: '',
  activityId: '',
  businessCategory: '',
  note: '',
});

const emptyForm = (): FormValues => ({
  type: 'expense',
  date: todayInJapan(),
  payment: '',
  partnerId: '',
  lines: [emptyLine()],
});

interface Pending {
  date: string;
  lines: JournalLine[];
  keepHeader: boolean;
}

type Notice =
  | { kind: 'none' }
  | { kind: 'success'; text: string }
  | { kind: 'error'; messages: string[] }
  | { kind: 'duplicate'; entries: SameDayEntry[]; pending: Pending }
  | { kind: 'conflict'; saved: SavedEntry };

// 一意キーは画面を開いている間だけ持つ。再読み込みやログアウトで失われる
const RESEND_NOTE =
  'この画面のまま、もう一度「登録」を押せば二重になりません。再読み込みやログアウトをした場合は、登録済みかどうかを確認してから入力してください。';

// 結果不明の送信がある状態でログインし直すと、一意キーが失われて二重登録を防げない
const CHECK_AFTER_LOGIN =
  '前の送信が登録されている可能性があります。ログインし直した後、登録済みかどうかを確認してから入力してください。';

function errorMessage(error: ApiError): string {
  // コードがないのは通信の失敗や時間切れ。DB側で登録された可能性がある
  if (!error.code)
    return `通信に失敗しました。登録できたかどうか分かりません。${RESEND_NOTE}`;
  // DB関数のメッセージは日本語。それ以外の内部の文言は出さない
  if (/[぀-ヿ一-鿿]/.test(error.message)) return error.message;
  return `登録できませんでした(エラーコード: ${error.code})。`;
}

function sameContent(saved: SavedEntry, date: string, lines: JournalLine[]): boolean {
  const normalize = (l: JournalLine) =>
    JSON.stringify([l.side, l.account_id, l.amount, l.partner_id, l.activity_id, l.business_category, l.note]);
  return (
    saved.status === 'active' &&
    saved.entry_date === date &&
    saved.lines.length === lines.length &&
    saved.lines.every((line, i) => normalize(line) === normalize(lines[i]!))
  );
}

export function EntryForm({ api, masters }: { api: KaikeiApi; masters: Masters }) {
  const [form, setForm] = useState<FormValues>(emptyForm);
  const [notice, setNotice] = useState<Notice>({ kind: 'none' });
  const [busy, setBusy] = useState(false);
  // 再送では同じキーを使い、成功したら作り直す
  const keyRef = useRef<string>(crypto.randomUUID());
  const busyRef = useRef(false);
  // 今のキーで、結果が分からない送信があったか。キーを作り直すときに消す
  const uncertainRef = useRef(false);
  // 前回値の問い合わせの返事が、取引先の切替より後に届いた場合に捨てる
  const lookupRef = useRef(0);
  // 選択肢を読み直したときに、新しい選択肢にない値を外したことを知らせる
  const [dropped, setDropped] = useState<string[]>([]);
  const seenMasters = useRef(masters);

  const income = form.type === 'income';
  const profitAccounts = masters.accounts.filter((a) => a.category === (income ? 'revenue' : 'expense'));
  const cashAccounts = masters.accounts.filter((a) => a.is_cash);
  const total = form.lines.reduce((sum, line) => sum + (parseAmount(line.amount) ?? 0), 0);

  function change(update: (current: FormValues) => FormValues) {
    setDropped([]);
    setForm(update);
    // 内容を直したら、確認やメッセージは出し直す。保存内容との食い違いは選ぶまで残す
    setNotice((current) => (current.kind === 'conflict' ? current : { kind: 'none' }));
  }

  function changeLine(key: string, patch: Partial<LineInput>) {
    change((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  }

  // 選択肢が変わったら、使えなくなった科目・活動・取引先・決済口座を外す(見えないまま送られるのを防ぐ)
  useEffect(() => {
    if (seenMasters.current === masters) return;
    const before = seenMasters.current;
    seenMasters.current = masters;
    const profitIds = new Set(
      masters.accounts.filter((a) => a.category === (form.type === 'income' ? 'revenue' : 'expense')).map((a) => String(a.id)),
    );
    const cashIds = new Set(masters.accounts.filter((a) => a.is_cash).map((a) => String(a.id)));
    const activityIds = new Set(masters.activities.map((a) => String(a.id)));
    const partnerIds = new Set(masters.partners.map((p) => String(p.id)));
    const accountName = (id: string) => before.accounts.find((a) => String(a.id) === id)?.name ?? '不明';
    const removed: string[] = [];
    const lines = form.lines.map((line) => {
      let next = line;
      if (line.accountId && !profitIds.has(line.accountId)) {
        removed.push(`科目「${accountName(line.accountId)}」`);
        next = { ...next, accountId: '', autoAccount: false };
      }
      if (line.activityId && !activityIds.has(line.activityId)) {
        const name = before.activities.find((a) => String(a.id) === line.activityId)?.name ?? '不明';
        removed.push(`活動「${name}」`);
        next = { ...next, activityId: '' };
      }
      return next;
    });
    let payment = form.payment;
    if (payment && payment !== 'unsettled' && !cashIds.has(payment)) {
      removed.push(`決済口座「${accountName(payment)}」`);
      payment = '';
    }
    let partnerId = form.partnerId;
    if (partnerId && !partnerIds.has(partnerId)) {
      const name = before.partners.find((p) => String(p.id) === partnerId)?.name ?? '不明';
      removed.push(`取引先「${name}」`);
      partnerId = '';
    }
    if (removed.length === 0) return;
    setForm({ ...form, payment, partnerId, lines });
    // 外す前の内容で作った重複の確認は使えないので消す(残すと外す前の内容で登録される)
    setNotice((current) => (current.kind === 'duplicate' ? { kind: 'none' } : current));
    // 前の案内は残し、同じ文言は重複させない
    setDropped((previous) => [...previous, ...removed.filter((r) => !previous.includes(r))]);
  }, [masters, form]);

  async function applyLastUsed(partnerId: string, type: EntryType) {
    const request = ++lookupRef.current;
    if (!partnerId) return;
    try {
      const last = await api.lastUsed(Number(partnerId), type);
      if (request !== lookupRef.current || !last) return;
      const category = BUSINESS_CATEGORIES.some((c) => c.value === last.business_category) ? last.business_category : '';
      setForm((f) => ({
        ...f,
        lines: f.lines.map((line) => {
          const next = { ...line };
          if (!next.accountId) {
            next.accountId = String(last.account_id);
            next.autoAccount = true;
          }
          if (!next.businessCategory && category) {
            next.businessCategory = category;
            next.autoCategory = true;
          }
          return next;
        }),
      }));
    } catch {
      // 初期値が入らないだけなので、入力は続けられる
    }
  }

  const clearAuto = (line: LineInput): LineInput => ({
    ...line,
    accountId: line.autoAccount ? '' : line.accountId,
    businessCategory: line.autoCategory ? '' : line.businessCategory,
    autoAccount: false,
    autoCategory: false,
  });

  function changePartner(partnerId: string) {
    change((f) => ({ ...f, partnerId, lines: f.lines.map(clearAuto) }));
    void applyLastUsed(partnerId, form.type);
  }

  function changeType(type: EntryType) {
    // 科目は収入と支出で選択肢が違うので選び直す
    change((f) => ({
      ...f,
      type,
      lines: f.lines.map((l) => ({ ...clearAuto(l), accountId: '' })),
    }));
    void applyLastUsed(form.partnerId, type);
  }

  function renewKey() {
    keyRef.current = crypto.randomUUID();
    uncertainRef.current = false;
  }

  /** エラーはすべてここから表示する。結果不明の送信があれば、二重登録の注意を残す */
  function showError(messages: string[], error?: unknown) {
    const auth = authMessage(error);
    const shown = auth ? [auth] : messages;
    if (uncertainRef.current) {
      if (auth) shown.push(CHECK_AFTER_LOGIN);
      else if (!shown.some((m) => m.includes(RESEND_NOTE)))
        shown.push(`前の送信が登録されている可能性があります。${RESEND_NOTE}`);
    }
    setNotice({ kind: 'error', messages: shown });
  }

  function reset(keepHeader: boolean) {
    renewKey();
    lookupRef.current++;
    setDropped([]);
    setForm((f) =>
      keepHeader ? { ...emptyForm(), type: f.type, date: f.date, payment: f.payment } : emptyForm(),
    );
  }

  /** このキーの伝票がすでにある場合。今の内容と同じときだけ成功とする */
  async function resolveSaved(pending: Pending): Promise<boolean> {
    let saved: SavedEntry | null;
    try {
      saved = await api.findByKey(keyRef.current);
    } catch (error) {
      // ここに来るのは同じキーの伝票があるときなので、前の送信は結果不明だったことになる
      uncertainRef.current = true;
      // 状況の説明は認証のエラーでも残すので、showError を通さない
      const situation =
        '前の送信で登録されている可能性がありますが、保存された内容を確認できませんでした。今の入力内容が保存されたとは限りません。';
      const auth = authMessage(error);
      setNotice({
        kind: 'error',
        messages: auth
          ? [situation, auth, CHECK_AFTER_LOGIN]
          : [situation, `通信を確かめてください。${RESEND_NOTE}`],
      });
      return true;
    }
    if (!saved) return false;
    if (sameContent(saved, pending.date, pending.lines)) {
      reset(pending.keepHeader);
      setNotice({ kind: 'success', text: `前の送信で登録できていました(伝票番号 ${saved.entry_number})。` });
    } else {
      setNotice({ kind: 'conflict', saved });
    }
    return true;
  }

  async function send(pending: Pending) {
    const error = await api.createEntry(keyRef.current, pending.date, pending.lines);
    if (!error) {
      reset(pending.keepHeader);
      setNotice({ kind: 'success', text: '登録しました。' });
      return;
    }
    // 23505 は、同じキーの伝票がすでにある場合
    if (error.code === '23505' && (await resolveSaved(pending))) return;
    if (!error.code) uncertainRef.current = true;
    showError([errorMessage(error)], error);
  }

  async function exclusively(action: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (notice.kind === 'conflict') return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const keepHeader = submitter?.getAttribute('value') === 'continue';
    const built = buildJournal(form, masters.accounts);
    if (!built.ok) {
      showError(built.errors);
      return;
    }
    const pending: Pending = { date: form.date, lines: built.lines, keepHeader };
    void exclusively(async () => {
      setNotice({ kind: 'none' });
      let sameDay: SameDayEntry[];
      try {
        sameDay = await api.listSameDay(pending.date);
      } catch (error) {
        showError(['通信に失敗し、重複の確認ができませんでした。もう一度「登録」を押してください。'], error);
        return;
      }
      // 自分のキーの伝票があれば、前の送信が成功している
      if (sameDay.some((e) => e.idempotency_key === keyRef.current) && (await resolveSaved(pending))) return;
      const similar = sameDay.filter(
        (entry) =>
          entry.journal_lines.reduce((sum, l) => sum + (l.side === 'debit' ? l.amount : 0), 0) === built.total &&
          (built.partnerId === null
            ? entry.journal_lines.every((l) => l.partner_id === null)
            : entry.journal_lines.some((l) => l.partner_id === built.partnerId)),
      );
      if (similar.length > 0) setNotice({ kind: 'duplicate', entries: similar, pending });
      else await send(pending);
    });
  }

  const accountName = (id: number) => masters.accounts.find((a) => a.id === id)?.name ?? `科目(ID ${id})`;

  return (
    <main className="entry">
      <h1>取引の登録</h1>
      <form onSubmit={submit} noValidate>
        <fieldset className="plain" disabled={busy}>
          {dropped.length > 0 && (
            <p role="status" className="warning">
              使えなくなったため外しました: {dropped.join('、')}。内容を確かめてから登録してください。
            </p>
          )}
          <fieldset className="type">
            <legend>収支</legend>
            {(['income', 'expense'] as const).map((type) => (
              <label key={type}>
                <input type="radio" name="type" checked={form.type === type} onChange={() => changeType(type)} />
                {type === 'income' ? '収入' : '支出'}
              </label>
            ))}
          </fieldset>

          <div className="header-fields">
            <label>
              発生日
              <input type="date" value={form.date} onChange={(e) => change((f) => ({ ...f, date: e.target.value }))} />
            </label>
            <label>
              決済口座
              <select value={form.payment} onChange={(e) => change((f) => ({ ...f, payment: e.target.value }))}>
                <option value="">選択してください</option>
                <option value="unsettled">未決済</option>
                {cashAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              取引先{form.payment === 'unsettled' && '(必須)'}
              <select value={form.partnerId} onChange={(e) => changePartner(e.target.value)}>
                <option value="">指定なし</option>
                {masters.partners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {form.lines.map((line, index) => (
            <fieldset key={line.key} className="line">
              <legend>明細 {index + 1}</legend>
              <label>
                科目
                <select
                  value={line.accountId}
                  onChange={(e) => changeLine(line.key, { accountId: e.target.value, autoAccount: false })}
                >
                  <option value="">選択してください</option>
                  {profitAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                金額(円)
                <input
                  className="amount"
                  inputMode="numeric"
                  value={line.amount}
                  onChange={(e) => changeLine(line.key, { amount: e.target.value })}
                />
              </label>
              <label>
                活動
                <select value={line.activityId} onChange={(e) => changeLine(line.key, { activityId: e.target.value })}>
                  <option value="">指定なし</option>
                  {masters.activities.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                事業区分
                <select
                  value={line.businessCategory}
                  onChange={(e) => changeLine(line.key, { businessCategory: e.target.value, autoCategory: false })}
                >
                  <option value="">選択してください</option>
                  {BUSINESS_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="note">
                備考
                <input value={line.note} onChange={(e) => changeLine(line.key, { note: e.target.value })} />
              </label>
              <div className="line-actions">
                <button
                  type="button"
                  className="secondary"
                  aria-label={`明細${index + 1}を複製`}
                  onClick={() =>
                    change((f) => ({
                      ...f,
                      lines: [
                        ...f.lines.slice(0, index + 1),
                        { ...line, key: crypto.randomUUID() },
                        ...f.lines.slice(index + 1),
                      ],
                    }))
                  }
                >
                  複製
                </button>
                <button
                  type="button"
                  className="secondary"
                  aria-label={`明細${index + 1}を削除`}
                  disabled={form.lines.length === 1}
                  onClick={() => change((f) => ({ ...f, lines: f.lines.filter((l) => l.key !== line.key) }))}
                >
                  削除
                </button>
              </div>
            </fieldset>
          ))}

          <div className="footer">
            <button
              type="button"
              className="secondary"
              onClick={() => change((f) => ({ ...f, lines: [...f.lines, emptyLine()] }))}
            >
              行を追加
            </button>
            <output aria-label="合計">合計 {formatYen(total)}</output>
          </div>

          {notice.kind === 'success' && (
            <p role="status" className="success">
              {notice.text}
            </p>
          )}
          {notice.kind === 'error' && (
            <div role="alert" className="error">
              {notice.messages.map((m) => (
                <p key={m}>{m}</p>
              ))}
            </div>
          )}
          {notice.kind === 'duplicate' && (
            <div role="alert" className="warning">
              <p>
                同じ日付・金額・取引先の伝票があります(伝票番号 {notice.entries.map((e) => e.entry_number).join('、')}
                )。二重登録でないか確認してください。
              </p>
              <button type="button" onClick={() => void exclusively(() => send(notice.pending))}>
                確認して登録する
              </button>
              <button type="button" className="secondary" onClick={() => setNotice({ kind: 'none' })}>
                登録をやめる
              </button>
            </div>
          )}
          {notice.kind === 'conflict' && (
            <div role="alert" className="error">
              <p>
                <strong>今の入力内容は保存されていません。</strong>
                {notice.saved.status === 'active'
                  ? `前の送信が成功していて、直す前の内容が伝票番号 ${notice.saved.entry_number} として登録されています。`
                  : `前の送信は伝票番号 ${notice.saved.entry_number} として登録されましたが、その伝票は取り消されています。`}
              </p>
              <p>
                {notice.saved.status === 'active' ? '保存されている内容' : '取り消された伝票の内容'}: 発生日{' '}
                {notice.saved.entry_date}
              </p>
              <ul>
                {notice.saved.lines.map((l, i) => (
                  <li key={i}>
                    {l.side === 'debit' ? '借方' : '貸方'} {accountName(l.account_id)} {formatYen(l.amount)}
                    {l.partner_id !== null &&
                      ` / ${masters.partners.find((p) => p.id === l.partner_id)?.name ?? `取引先(ID ${l.partner_id})`}`}
                    {l.note && ` / ${l.note}`}
                  </li>
                ))}
              </ul>
              <p>
                {notice.saved.status === 'active'
                  ? 'この画面では伝票の修正や取消はできません。今の内容を別の伝票として登録すると、保存済みの伝票と両方が残ります。'
                  : '今の内容を登録する場合は、別の伝票として登録し直してください。'}
              </p>
              <button
                type="button"
                onClick={() => {
                  reset(false);
                  setNotice({ kind: 'none' });
                }}
              >
                {notice.saved.status === 'active' ? '保存済みの内容でよい(入力を消す)' : '登録しない(入力を消す)'}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  renewKey();
                  setNotice({ kind: 'none' });
                }}
              >
                別の伝票として登録し直す
              </button>
            </div>
          )}

          <div className="submit">
            <button type="submit" value="once" disabled={notice.kind === 'conflict' || notice.kind === 'duplicate'}>
              登録
            </button>
            <button type="submit" value="continue" disabled={notice.kind === 'conflict' || notice.kind === 'duplicate'}>
              登録して続けて入力
            </button>
            {busy && <span>送信中…</span>}
          </div>
        </fieldset>
      </form>
    </main>
  );
}
