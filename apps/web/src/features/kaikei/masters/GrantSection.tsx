import { useCallback, useRef, useState } from 'react';
import type { MasterGrant } from '../masterApi';
import { Loaded, NameEditor, useMasterList, type Editing } from './masterUi';
import type { SectionProps } from './FiscalYearSection';

export function GrantSection({ api, onChanged, onBusyChange }: SectionProps) {
  const load = useCallback(() => api.listGrants(), [api]);
  const list = useMasterList(load, { onChanged, onBusyChange });
  const [editing, setEditing] = useState<Editing<MasterGrant> | null>(null);
  const serial = useRef(0);

  async function openRow(id: number) {
    const rows = await list.fetchFresh(() => api.listGrants());
    if (!rows) return;
    const row = rows.find((r) => r.id === id);
    if (!row) return list.setNotice({ kind: 'error', text: '対象が見つかりません。一覧を読み直してください。' });
    setEditing({ id, row, key: ++serial.current });
  }

  async function save(current: Editing<MasterGrant>, name: string) {
    const id = current.id;
    const outcome = await list.write({
      guard: id !== null && current.row ? { fetchRows: () => api.listGrants(), row: current.row } : undefined,
      action: () => (id === null ? api.createGrant(name) : api.updateGrant(id, name)),
      successText: id === null ? '助成金を追加しました。' : '助成金の名称を変更しました。',
    });
    if (outcome === 'saved' || outcome === 'stale') setEditing(null);
  }

  return (
    <Loaded list={list}>
      {(grants) => (
        <>
          <button type="button" onClick={() => setEditing({ id: null, row: null, key: ++serial.current })}>
            助成金を追加
          </button>
          {editing && (editing.id === null || editing.row) && (
            <NameEditor
              key={editing.key}
              title={editing.row ? '助成金の名称変更' : '助成金の追加'}
              initialName={editing.row?.name ?? ''}
              initialDisabled={false}
              showDisabled={false}
              onSave={(name) => void save(editing, name)}
              onCancel={() => setEditing(null)}
            />
          )}
          <table>
            <thead>
              <tr>
                <th>名称</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {grants.map((g) => (
                <tr key={g.id}>
                  <td>{g.name}</td>
                  <td>
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`${g.name}の名称を変更`}
                      onClick={() => void openRow(g.id)}
                    >
                      変更
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Loaded>
  );
}
