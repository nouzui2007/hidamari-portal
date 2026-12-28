import { useCallback } from 'react';
import { todayInJapan } from '../date';
import type { FiscalYear, MasterApi } from '../masterApi';
import { Loaded, useMasterList } from './masterUi';

/** 作れる最初の年度。DB関数 create_fiscal_year の下限と同じ */
const FIRST_YEAR = 2024;

const STATUS_LABEL: Record<FiscalYear['status'], string> = { open: '未確定', closed: '決算確定' };

export function FiscalYearSection({ api, onChanged, onBusyChange }: SectionProps) {
  const load = useCallback(() => api.listFiscalYears(), [api]);
  const list = useMasterList(load, { onChanged, onBusyChange });

  return (
    <Loaded list={list}>
      {(years) => {
        // 作れるのは最後の年度の翌年だけ。DB関数も同じ範囲を検査する
        const next = years.length === 0 ? FIRST_YEAR : Math.max(...years.map((y) => y.year)) + 1;
        const latestAllowed = Number(todayInJapan().slice(0, 4)) + 1;
        const creatable = next <= latestAllowed;
        return (
          <>
            {creatable ? (
              <button
                type="button"
                onClick={() => void list.write({ action: () => api.createFiscalYear(next), successText: `${next}年度を作成しました。` })}
              >
                {next}年度を作成
              </button>
            ) : (
              <p className="hint">作成できるのは翌年度までです。</p>
            )}
            <table>
              <thead>
                <tr>
                  <th>年度</th>
                  <th>期間</th>
                  <th>状態</th>
                </tr>
              </thead>
              <tbody>
                {years.map((y) => (
                  <tr key={y.id}>
                    <td>{y.year}年度</td>
                    <td>
                      {y.start_date} 〜 {y.end_date}
                    </td>
                    <td>{STATUS_LABEL[y.status]}</td>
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

export interface SectionProps {
  api: MasterApi;
  onChanged: () => void;
  onBusyChange: (busy: boolean) => void;
}
