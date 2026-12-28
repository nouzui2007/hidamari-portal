import { useCallback, useState } from 'react';
import type { MasterApi } from '../masterApi';
import { Loaded, NameEditor, useMasterList } from './masterUi';

export function ActivitySection({ api, onChanged }: { api: MasterApi; onChanged: () => void }) {
  const load = useCallback(() => api.listActivities(), [api]);
  const list = useMasterList(load, onChanged);
  // null は追加、IDは変更
  const [editing, setEditing] = useState<{ id: number | null } | null>(null);

  async function save(id: number | null, name: string, isDisabled: boolean) {
    const ok =
      id === null
        ? await list.write(() => api.createActivity(name), '活動を追加しました。')
        : await list.write(() => api.updateActivity(id, name, isDisabled), '活動を変更しました。');
    if (ok) setEditing(null);
  }

  return (
    <Loaded list={list}>
      {(activities) => {
        const target = editing?.id == null ? null : activities.find((a) => a.id === editing.id) ?? null;
        return (
          <>
            <button type="button" onClick={() => setEditing({ id: null })}>
              活動を追加
            </button>
            {editing && (editing.id === null || target) && (
              <NameEditor
                key={editing.id ?? 'new'}
                title={target ? '活動の変更' : '活動の追加'}
                initialName={target?.name ?? ''}
                initialDisabled={target?.is_disabled ?? false}
                showDisabled={target !== null}
                onSave={(name, isDisabled) => void save(editing.id, name, isDisabled)}
                onCancel={() => setEditing(null)}
              />
            )}
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>状態</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {activities.map((a) => (
                  <tr key={a.id}>
                    <td>{a.name}</td>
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
