import { useCallback, useRef, useState } from 'react';
import type { MasterActivity } from '../masterApi';
import { Loaded, NameEditor, useMasterList, type Editing } from './masterUi';
import type { SectionProps } from './FiscalYearSection';

export function ActivitySection({ api, onChanged, onBusyChange }: SectionProps) {
  const load = useCallback(() => api.listActivities(), [api]);
  const list = useMasterList(load, { onChanged, onBusyChange });
  const [editing, setEditing] = useState<Editing<MasterActivity> | null>(null);
  const serial = useRef(0);

  async function openRow(id: number) {
    const rows = await list.fetchFresh(() => api.listActivities());
    if (!rows) return;
    const row = rows.find((r) => r.id === id);
    if (!row) return list.setNotice({ kind: 'error', text: '対象が見つかりません。一覧を読み直してください。' });
    setEditing({ id, row, key: ++serial.current });
  }

  async function save(current: Editing<MasterActivity>, name: string, isDisabled: boolean) {
    const id = current.id;
    const outcome = await list.write({
      guard: id !== null && current.row ? { fetchRows: () => api.listActivities(), row: current.row } : undefined,
      action: () => (id === null ? api.createActivity(name) : api.updateActivity(id, name, isDisabled)),
      successText: id === null ? '活動を追加しました。' : '活動を変更しました。',
    });
    if (outcome === 'saved' || outcome === 'stale') setEditing(null);
  }

  return (
    <Loaded list={list}>
      {(activities) => (
        <>
          <button type="button" onClick={() => setEditing({ id: null, row: null, key: ++serial.current })}>
            活動を追加
          </button>
          {editing && (editing.id === null || editing.row) && (
            <NameEditor
              key={editing.key}
              title={editing.row ? '活動の変更' : '活動の追加'}
              initialName={editing.row?.name ?? ''}
              initialDisabled={editing.row?.is_disabled ?? false}
              showDisabled={editing.row !== null}
              onSave={(name, isDisabled) => void save(editing, name, isDisabled)}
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
                      onClick={() => void openRow(a.id)}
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
