import { useState } from 'react';
import type { MasterApi } from '../masterApi';
import { AccountSection } from './AccountSection';
import { ActivitySection } from './ActivitySection';
import { FiscalYearSection } from './FiscalYearSection';
import { GrantSection } from './GrantSection';
import { PartnerSection } from './PartnerSection';

type SectionKey = 'fiscal' | 'accounts' | 'activities' | 'partners' | 'grants';

const SECTIONS: [SectionKey, string][] = [
  ['fiscal', '会計年度'],
  ['accounts', '勘定科目'],
  ['activities', '活動'],
  ['partners', '取引先'],
  ['grants', '助成金'],
];

/** マスタ管理。選んだ種類だけを読み込む。取引の登録の選択肢は onChanged で更新する */
export function MastersScreen({ api, onChanged }: { api: MasterApi; onChanged: () => void }) {
  const [section, setSection] = useState<SectionKey>('fiscal');

  return (
    <main className="entry">
      <h1>マスタ管理</h1>
      <nav className="sub-tabs" aria-label="マスタの種類">
        {SECTIONS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={section === key ? undefined : 'secondary'}
            aria-pressed={section === key}
            onClick={() => setSection(key)}
          >
            {label}
          </button>
        ))}
      </nav>
      {section === 'fiscal' && <FiscalYearSection api={api} onChanged={onChanged} />}
      {section === 'accounts' && <AccountSection api={api} onChanged={onChanged} />}
      {section === 'activities' && <ActivitySection api={api} onChanged={onChanged} />}
      {section === 'partners' && <PartnerSection api={api} onChanged={onChanged} />}
      {section === 'grants' && <GrantSection api={api} onChanged={onChanged} />}
    </main>
  );
}
