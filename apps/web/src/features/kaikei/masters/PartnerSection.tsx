import { useCallback, useRef, useState, type FormEvent } from 'react';
import type { MasterPartner, PartnerInput, UserName } from '../masterApi';
import { Loaded, useMasterList, type Editing } from './masterUi';
import type { SectionProps } from './FiscalYearSection';

interface PartnerData {
  partners: MasterPartner[];
  users: UserName[];
}

interface Draft {
  name: string;
  kind: 'business' | 'individual';
  aliases: string[];
  /** '' は紐付けなし */
  profileId: string;
  /** 個人から事業者に変えるとき、紐付けが外れることを確認したか */
  confirmUnlink: boolean;
}

const KIND_LABEL: Record<MasterPartner['kind'], string> = { business: '事業者', individual: '個人' };

function PartnerEditor({
  initial,
  users,
  onSave,
  onCancel,
}: {
  initial: MasterPartner | null;
  /** 選べる利用者。ほかの取引先に紐付いている利用者は含めない */
  users: UserName[];
  onSave: (input: PartnerInput) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => ({
    name: initial?.name ?? '',
    kind: initial?.kind ?? 'business',
    aliases: initial ? [...initial.aliases] : [],
    profileId: initial?.profile_id ?? '',
    confirmUnlink: false,
  }));
  const [error, setError] = useState<string | null>(null);

  const update = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const individual = draft.kind === 'individual';
  // 個人の紐付けを持つ取引先を事業者に変えると、DBは利用者と会員の紐付けを外す
  const wasLinked = initial?.kind === 'individual' && (initial.profile_id !== null || initial.member_id !== null);
  const unlinking = wasLinked && draft.kind === 'business';
  const linkedName = users.find((u) => u.id === initial?.profile_id)?.display_name ?? null;
  const unlinkParts = [
    ...(initial?.profile_id ? [`利用者「${linkedName ?? '不明'}」`] : []),
    ...(initial?.member_id ? ['会員'] : []),
  ];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draft.name.trim();
    if (name === '') return setError('名称を入力してください。');
    if (unlinking && !draft.confirmUnlink) return setError('紐付けが外れることを確認してください。');
    setError(null);
    onSave({
      name,
      kind: draft.kind,
      aliases: draft.aliases.map((a) => a.trim()).filter((a) => a !== ''),
      // 会員の紐付けはこの画面では変えない。事業者のときはDBの制約で外れる
      member_id: individual ? (initial?.member_id ?? null) : null,
      profile_id: individual && draft.profileId !== '' ? draft.profileId : null,
    });
  }

  return (
    <form className="editor" onSubmit={submit} noValidate>
      <h3>{initial ? '取引先の変更' : '取引先の追加'}</h3>
      <label>
        名称
        <input value={draft.name} onChange={(e) => update({ name: e.target.value })} />
      </label>
      <fieldset className="type">
        <legend>種別</legend>
        {(['business', 'individual'] as const).map((kind) => (
          <label key={kind}>
            <input type="radio" name="partner-kind" checked={draft.kind === kind} onChange={() => update({ kind })} />
            {KIND_LABEL[kind]}
          </label>
        ))}
      </fieldset>
      <fieldset className="plain">
        <legend>別名</legend>
        {draft.aliases.map((alias, i) => (
          <div className="alias-row" key={i}>
            <input
              aria-label={`別名${i + 1}`}
              value={alias}
              onChange={(e) => update({ aliases: draft.aliases.map((a, j) => (j === i ? e.target.value : a)) })}
            />
            <button
              type="button"
              className="secondary"
              aria-label={`別名${i + 1}を削除`}
              onClick={() => update({ aliases: draft.aliases.filter((_, j) => j !== i) })}
            >
              削除
            </button>
          </div>
        ))}
        <button type="button" className="secondary" onClick={() => update({ aliases: [...draft.aliases, ''] })}>
          別名を追加
        </button>
      </fieldset>
      {individual && (
        <label>
          利用者との紐付け(任意)
          <select value={draft.profileId} onChange={(e) => update({ profileId: e.target.value })}>
            <option value="">紐付けなし</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.display_name}
              </option>
            ))}
          </select>
        </label>
      )}
      {individual && initial?.member_id != null && <p className="hint">会員と紐付いています。この画面では変えません。</p>}
      {unlinking && (
        <>
          <p className="hint">事業者に変えると、{unlinkParts.join('と')}との紐付けが外れます。</p>
          <label className="check">
            <input type="checkbox" checked={draft.confirmUnlink} onChange={(e) => update({ confirmUnlink: e.target.checked })} />
            紐付けが外れることを確認しました
          </label>
        </>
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

export function PartnerSection({ api, onChanged, onBusyChange }: SectionProps) {
  const load = useCallback(
    async (): Promise<PartnerData> => {
      const [partners, users] = await Promise.all([api.listPartners(), api.listUserNames()]);
      return { partners, users };
    },
    [api],
  );
  const list = useMasterList(load, { onChanged, onBusyChange });
  const [editing, setEditing] = useState<Editing<MasterPartner> | null>(null);
  const [query, setQuery] = useState('');
  // 追加の結果が分からず、一覧でも確かめられていない。次の保存の前に取り直す
  const [unsure, setUnsure] = useState(false);
  const serial = useRef(0);

  async function openRow(id: number) {
    const rows = await list.fetchFresh(() => api.listPartners());
    if (!rows) return;
    const row = rows.find((r) => r.id === id);
    if (!row) return list.setNotice({ kind: 'error', text: '対象が見つかりません。一覧を読み直してください。' });
    setEditing({ id, row, key: ++serial.current });
  }

  async function save(current: Editing<MasterPartner>, input: PartnerInput) {
    const id = current.id;
    // 結果が分からない追加の後は、同じ名称が入っていないか確かめてから保存する(二重登録を防ぐ)
    const precheck =
      id === null && unsure
        ? {
            fetchRows: () => api.listPartners(),
            exists: (rows: MasterPartner[]) => rows.some((p) => p.name === input.name),
            duplicateText: '同じ名称の取引先がすでに登録されています。前の保存は反映されていたため、入力を閉じました。',
            failText: '一覧を取り直せませんでした。保存していません。',
          }
        : undefined;
    const outcome = await list.write({
      guard: id !== null && current.row ? { fetchRows: () => api.listPartners(), row: current.row } : undefined,
      precheck,
      action: () => (id === null ? api.createPartner(input) : api.updatePartner(id, input)),
      successText: id === null ? '取引先を追加しました。' : '取引先を変更しました。',
    });
    if (outcome === 'saved' || outcome === 'duplicate') setUnsure(false);
    if (outcome === 'saved' || outcome === 'stale' || outcome === 'duplicate') setEditing(null);
    if (outcome === 'unknown' && id === null) {
      // 反映されたかを一覧で確かめる。取り直せなければ、次の保存の前にもう一度確かめる
      const rows = await list.fetchFresh(() => api.listPartners(), '一覧を取り直せませんでした。反映されたかどうか分かりません。');
      if (!rows) return setUnsure(true);
      if (rows.some((p) => p.name === input.name)) {
        setUnsure(false);
        setEditing(null);
        list.setNotice({
          kind: 'error',
          text: '同じ名称の取引先がすでに登録されています。前の保存は反映されていたため、入力を閉じました。',
        });
        await list.reload();
      }
    }
  }

  return (
    <Loaded list={list}>
      {({ partners, users }) => {
        const q = query.trim();
        const shown = q === '' ? partners : partners.filter((p) => p.name.includes(q) || p.aliases.some((a) => a.includes(q)));
        // 利用者は1人1件まで紐付く。ほかの取引先に紐付いている利用者は選べないようにする
        const taken = new Set(partners.filter((p) => p.id !== (editing?.id ?? -1)).map((p) => p.profile_id));
        const userName = new Map(users.map((u) => [u.id, u.display_name]));
        return (
          <>
            <button type="button" onClick={() => setEditing({ id: null, row: null, key: ++serial.current })}>
              取引先を追加
            </button>
            {editing && (editing.id === null || editing.row) && (
              <PartnerEditor
                key={editing.key}
                initial={editing.row}
                users={users.filter((u) => !taken.has(u.id))}
                onSave={(input) => void save(editing, input)}
                onCancel={() => setEditing(null)}
              />
            )}
            <label>
              名称・別名で絞り込み
              <input value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>種別</th>
                  <th>別名</th>
                  <th>紐付け</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>{KIND_LABEL[p.kind]}</td>
                    <td>{p.aliases.join('、')}</td>
                    <td>
                      {[
                        p.profile_id && `利用者(${userName.get(p.profile_id) ?? '不明'})`,
                        p.member_id !== null && '会員',
                      ]
                        .filter(Boolean)
                        .join('、')}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        aria-label={`${p.name}を変更`}
                        onClick={() => void openRow(p.id)}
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
