import { useCallback, useState, type FormEvent } from 'react';
import type { AccountCategory, AccountInput, MasterAccount, MasterApi } from '../masterApi';
import { Loaded, useMasterList } from './masterUi';

/** DB関数 update_account が使用停止を拒否する初期科目。画面も停止の操作を出さない */
const NON_DISABLEABLE_CODES = [
  'cash',
  'bank_1',
  'bank_2',
  'accounts_receivable',
  'other_receivable',
  'accounts_payable',
  'net_assets_brought_forward',
];

const CATEGORY_LABEL: Record<AccountCategory, string> = {
  asset: '資産',
  liability: '負債',
  net_asset: '正味財産',
  revenue: '収益',
  expense: '費用',
};

/** 新しく作れる区分。正味財産は初期科目だけが持つ(DBの制約) */
const NEW_CATEGORIES: AccountCategory[] = ['asset', 'liability', 'revenue', 'expense'];

interface Draft extends AccountInput {
  is_disabled: boolean;
}

/** 区分に合わない現金預金・消込対象の指定を外す(DBの制約と同じ) */
function applyRules(draft: Draft): Draft {
  const asset = draft.category === 'asset';
  const isCash = asset && draft.is_cash;
  const reconcilable = (asset || draft.category === 'liability') && draft.is_reconcilable && !isCash;
  return { ...draft, is_cash: isCash, is_reconcilable: reconcilable };
}

function AccountEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: MasterAccount | null;
  onSave: (input: Draft) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() =>
    initial
      ? {
          name: initial.name,
          category: initial.category,
          is_cash: initial.is_cash,
          is_reconcilable: initial.is_reconcilable,
          is_disabled: initial.is_disabled,
        }
      : { name: '', category: 'asset', is_cash: false, is_reconcilable: false, is_disabled: false },
  );
  const [error, setError] = useState<string | null>(null);

  // 初期科目は区分・現金預金・消込対象を変えられない
  const coded = initial?.code != null;
  const canDisable = initial !== null && !(initial.code !== null && NON_DISABLEABLE_CODES.includes(initial.code));
  const asset = draft.category === 'asset';
  const categories = initial?.category === 'net_asset' ? [...NEW_CATEGORIES, 'net_asset' as const] : NEW_CATEGORIES;

  function update(patch: Partial<Draft>) {
    setDraft((d) => applyRules({ ...d, ...patch }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draft.name.trim();
    if (name === '') return setError('名称を入力してください。');
    setError(null);
    onSave({ ...draft, name });
  }

  return (
    <form className="editor" onSubmit={submit} noValidate>
      <h3>{initial ? '勘定科目の変更' : '勘定科目の追加'}</h3>
      <label>
        名称
        <input value={draft.name} onChange={(e) => update({ name: e.target.value })} />
      </label>
      <label>
        区分
        <select
          value={draft.category}
          disabled={coded}
          onChange={(e) => update({ category: e.target.value as AccountCategory })}
        >
          {categories.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={draft.is_cash}
          disabled={coded || !asset}
          onChange={(e) => update({ is_cash: e.target.checked })}
        />
        現金預金
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={draft.is_reconcilable}
          disabled={coded || draft.is_cash || !(asset || draft.category === 'liability')}
          onChange={(e) => update({ is_reconcilable: e.target.checked })}
        />
        消込対象(取引先が必須)
      </label>
      {initial && canDisable && (
        <label className="check">
          <input type="checkbox" checked={draft.is_disabled} onChange={(e) => update({ is_disabled: e.target.checked })} />
          使用停止
        </label>
      )}
      {initial && !canDisable && <p className="note">この科目は使用停止できません。</p>}
      {coded && <p className="note">初期科目のため、区分・現金預金・消込対象は変更できません。</p>}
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

export function AccountSection({ api, onChanged }: { api: MasterApi; onChanged: () => void }) {
  const load = useCallback(() => api.listAccounts(), [api]);
  const list = useMasterList(load, onChanged);
  // null は追加、IDは変更
  const [editing, setEditing] = useState<{ id: number | null } | null>(null);

  async function save(id: number | null, draft: Draft) {
    const input: AccountInput = {
      name: draft.name,
      category: draft.category,
      is_cash: draft.is_cash,
      is_reconcilable: draft.is_reconcilable,
    };
    const ok =
      id === null
        ? await list.write(() => api.createAccount(input), '勘定科目を追加しました。')
        : await list.write(() => api.updateAccount(id, { ...input, is_disabled: draft.is_disabled }), '勘定科目を変更しました。');
    if (ok) setEditing(null);
  }

  return (
    <Loaded list={list}>
      {(accounts) => {
        const target = editing === null ? null : editing.id === null ? null : accounts.find((a) => a.id === editing.id) ?? null;
        return (
          <>
            <button type="button" onClick={() => setEditing({ id: null })}>
              勘定科目を追加
            </button>
            {editing && (editing.id === null || target) && (
              <AccountEditor
                key={editing.id ?? 'new'}
                initial={target}
                onSave={(draft) => void save(editing.id, draft)}
                onCancel={() => setEditing(null)}
              />
            )}
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>種別</th>
                  <th>区分</th>
                  <th>現金預金</th>
                  <th>消込対象</th>
                  <th>状態</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id}>
                    <td>{a.name}</td>
                    <td>{a.code ? '初期' : '追加'}</td>
                    <td>{CATEGORY_LABEL[a.category]}</td>
                    <td>{a.is_cash ? 'はい' : ''}</td>
                    <td>{a.is_reconcilable ? 'はい' : ''}</td>
                    <td>{a.is_disabled ? '使用停止' : '使用中'}</td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        aria-label={`${a.name}を変更`}
                        onClick={() => setEditing({ id: a.id })}
                      >
                        変更
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        );
      }}
    </Loaded>
  );
}
