import { useCallback, useState } from 'react';
import type { MasterApi } from '../masterApi';
import { Loaded, NameEditor, useMasterList } from './masterUi';

export function GrantSection({ api, onChanged }: { api: MasterApi; onChanged: () => void }) {
  const load = useCallback(() => api.listGrants(), [api]);
  const list = useMasterList(load, onChanged);
  // null は追加、IDは名称変更
  const [editing, setEditing] = useState<{ id: number | null } | null>(null);

  async function save(id: number | null, name: string) {
    const ok =
      id === null
        ? await list.write(() => api.createGrant(name), '助成金を追加しました。')
        : await list.write(() => api.updateGrant(id, name), '助成金の名称を変更しました。');
    if (ok) setEditing(null);
  }

  return (
    <Loaded list={list}>
      {(grants) => {
        const target = editing?.id == null ? null : grants.find((g) => g.id === editing.id) ?? null;
        return (
          <>
            <button type="button" onClick={() => setEditing({ id: null })}>
              助成金を追加
            </button>
            {editing && (editing.id === null || target) && (
              <NameEditor
                key={editing.id ?? 'new'}
                title={target ? '助成金の名称変更' : '助成金の追加'}
                initialName={target?.name ?? ''}
                initialDisabled={false}
                showDisabled={false}
                onSave={(name) => void save(editing.id, name)}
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
                        onClick={() => setEditing({ id: g.id })}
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
