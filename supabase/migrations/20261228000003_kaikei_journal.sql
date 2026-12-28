-- 伝票と消込(仕様書4章・8章)
--
-- 二段で強制する。
--   トリガーと制約: どの経路でも崩してはいけない整合性(貸借一致、取引先必須、消込の条件と上限など)
--   公開する関数:   通常の操作だけの規則(締め、決算確定、切替確定前の制限、版番号、権限)
-- 後で足す移行の専用経路は、公開関数を通さずにテーブルへ書く。そのため締めの制約を受けず、
-- 移行フラグのある伝票だけ、切替確定前の削除と事業区分「未区分」が許される。

-- ---------------------------------------------------------------- テーブル

create table accounting.journal_entries (
  id bigint generated always as identity primary key,
  fiscal_year_id bigint not null references accounting.fiscal_years (id),
  entry_number integer not null check (entry_number > 0),
  entry_date date not null,                -- 発生日
  source text not null check (source in ('manual', 'settlement', 'migration')), -- 登録元
  status text not null default 'active' check (status in ('active', 'cancelled')),
  freee_number text,
  corrects_entry_id bigint references accounting.journal_entries (id), -- 訂正元
  idempotency_key uuid unique,             -- 一意キー
  version integer not null default 1,
  created_by uuid references public.profiles (id),
  updated_by uuid references public.profiles (id),
  cancel_reason text,
  is_migrated boolean not null default false,
  unique (fiscal_year_id, entry_number),
  check (is_migrated or (idempotency_key is not null and created_by is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create index journal_entries_date_idx on accounting.journal_entries (entry_date);
create index journal_entries_corrects_idx on accounting.journal_entries (corrects_entry_id);

create table accounting.journal_lines (
  id bigint generated always as identity primary key,
  entry_id bigint not null references accounting.journal_entries (id),
  line_no integer not null,
  side text not null check (side in ('debit', 'credit')),
  account_id bigint not null references accounting.accounts (id),
  amount bigint not null check (amount > 0), -- 円
  tax_category text
    check (tax_category in ('out_of_scope', 'taxable_purchase', 'taxable_sale', 'exempt')),
  partner_id bigint references accounting.partners (id),
  activity_id bigint references accounting.activities (id),
  grant_id bigint references accounting.grants (id),
  business_category text not null default 'unassigned'
    check (business_category in ('profit', 'non_profit', 'common', 'unassigned')),
  note text not null default '',
  unique (entry_id, line_no) deferrable initially deferred
);
create index journal_lines_account_idx on accounting.journal_lines (account_id);

-- 元の明細は科目の通常の側(資産は借方、負債は貸方)、決済側はその反対
create table accounting.settlements (
  id bigint generated always as identity primary key,
  original_line_id bigint not null references accounting.journal_lines (id),
  settling_line_id bigint not null references accounting.journal_lines (id),
  amount bigint not null check (amount > 0),
  unique (original_line_id, settling_line_id), -- 二重送信で2件できない
  check (original_line_id <> settling_line_id)
);
create index settlements_settling_idx on accounting.settlements (settling_line_id);

-- 解除しても行は残す
create table accounting.month_closings (
  id bigint generated always as identity primary key,
  fiscal_year_id bigint not null references accounting.fiscal_years (id),
  month date not null check (extract(day from month) = 1),
  closed_at timestamptz not null default now(),
  closed_by uuid references public.profiles (id),
  reopened_at timestamptz,
  reopened_by uuid references public.profiles (id),
  reopen_reason text,
  check ((reopened_at is null) = (reopen_reason is null))
);
create unique index month_closings_closed_key on accounting.month_closings (month)
  where reopened_at is null;

-- ---------------------------------------------------------------- 整合性(全経路)

create function private.switchover_confirmed() returns boolean
language sql stable set search_path = ''
as $$
  select exists (select 1 from accounting.fiscal_years f
                 where f.year = 2026 and f.switchover_confirmed)
$$;

create function private.line_settled(p_line_id bigint) returns numeric
language sql stable set search_path = ''
as $$
  select coalesce(sum(s.amount), 0) from accounting.settlements s
  where s.original_line_id = p_line_id or s.settling_line_id = p_line_id
$$;

create function private.has_active_correction(p_entry_id bigint) returns boolean
language sql stable set search_path = ''
as $$
  select exists (select 1 from accounting.journal_entries e
                 where e.corrects_entry_id = p_entry_id and e.status = 'active')
$$;

create function private.check_entry() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not old.is_migrated or private.switchover_confirmed() then
      raise exception '伝票は削除できません。取消してください' using errcode = '23514';
    end if;
    return old;
  end if;
  if not exists (select 1 from accounting.fiscal_years f
                 where f.id = new.fiscal_year_id
                   and new.entry_date between f.start_date and f.end_date) then
    raise exception '発生日が年度の期間外です' using errcode = '23514';
  end if;
  -- 移行データを追加できるのは、切替確定前で、取込の対象期間だけ
  if tg_op = 'INSERT' and new.is_migrated
     and (private.switchover_confirmed() or new.entry_date > date '2027-02-28') then
    raise exception '移行データは切替確定前の2027年2月28日以前だけ追加できます' using errcode = '23514';
  end if;
  if new.corrects_entry_id is not null and exists (
    select 1 from accounting.journal_entries o
    where o.id = new.corrects_entry_id and new.entry_date < o.entry_date
  ) then
    raise exception '訂正の発生日は元の伝票より前にできません' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    -- 訂正伝票がある伝票は版番号と更新者だけ変えられる(訂正の操作で版を上げるため)
    if private.has_active_correction(old.id)
       and to_jsonb(new) - array['version', 'updated_by']
           is distinct from to_jsonb(old) - array['version', 'updated_by'] then
      raise exception '訂正伝票がある伝票は変更・取消できません' using errcode = '23514';
    end if;
    if old.status = 'cancelled' then
      raise exception '取消した伝票は変更できません' using errcode = '23514';
    end if;
    if (new.fiscal_year_id, new.entry_number, new.is_migrated, new.idempotency_key,
        new.created_by, new.corrects_entry_id)
       is distinct from
       (old.fiscal_year_id, old.entry_number, old.is_migrated, old.idempotency_key,
        old.created_by, old.corrects_entry_id) then
      raise exception '伝票の年度、番号、訂正元などは変更できません' using errcode = '23514';
    end if;
    if new.status = 'cancelled' and exists (
      select 1 from accounting.journal_lines l
      where l.entry_id = new.id and private.line_settled(l.id) > 0
    ) then
      raise exception '消込のある伝票は取消できません。先に消込を外してください' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

create trigger check_entry before insert or update or delete on accounting.journal_entries
  for each row execute function private.check_entry();

create function private.check_line() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_entry accounting.journal_entries;
  v_account accounting.accounts;
begin
  select * into v_entry from accounting.journal_entries where id = new.entry_id;
  select * into v_account from accounting.accounts where id = new.account_id;
  if v_entry.status = 'cancelled' then
    raise exception '取消した伝票は変更できません' using errcode = '23514';
  end if;
  if v_account.is_reconcilable and new.partner_id is null then
    raise exception '債権債務の行には取引先が必要です' using errcode = '23514';
  end if;
  if v_account.category in ('revenue', 'expense')
     and new.business_category = 'unassigned' and not v_entry.is_migrated then
    raise exception '収益・費用の行には事業区分が必要です' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    if (new.entry_id, new.account_id, new.partner_id, new.amount, new.side)
       is distinct from (old.entry_id, old.account_id, old.partner_id, old.amount, old.side)
       and private.line_settled(old.id) > 0 then
      raise exception '消込のある明細は科目・取引先・金額・貸借を変更できません' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

create trigger check_line before insert or update on accounting.journal_lines
  for each row execute function private.check_line();

-- 訂正伝票がある元の伝票は、明細の追加・変更・削除もできない
create function private.check_corrected() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if (tg_op <> 'INSERT' and private.has_active_correction(old.entry_id))
     or (tg_op <> 'DELETE' and private.has_active_correction(new.entry_id)) then
    raise exception '訂正伝票がある伝票は変更・取消できません' using errcode = '23514';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end $$;

create trigger check_corrected before insert or update or delete on accounting.journal_lines
  for each row execute function private.check_corrected();

create function private.assert_balanced(p_entry_id bigint) returns void
language plpgsql set search_path = ''
as $$
declare
  v_count bigint;
  v_diff numeric;
begin
  if not exists (select 1 from accounting.journal_entries where id = p_entry_id) then
    return;
  end if;
  select count(*), coalesce(sum(case side when 'debit' then amount else -amount end), 0)
    into v_count, v_diff
    from accounting.journal_lines where entry_id = p_entry_id;
  if v_count = 0 or v_diff <> 0 then
    raise exception '借方と貸方の合計が一致しません' using errcode = '23514';
  end if;
end $$;

-- コミット時に呼び出し元のロールで動くため security definer
create function private.check_balance() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'journal_entries' then
    perform private.assert_balanced(new.id);
  else
    if tg_op <> 'INSERT' then perform private.assert_balanced(old.entry_id); end if;
    if tg_op <> 'DELETE' then perform private.assert_balanced(new.entry_id); end if;
  end if;
  return null;
end $$;

create constraint trigger balanced after insert on accounting.journal_entries
  deferrable initially deferred for each row execute function private.check_balance();
create constraint trigger balanced after insert or update or delete on accounting.journal_lines
  deferrable initially deferred for each row execute function private.check_balance();

create function private.check_settlement() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_original record;
  v_settling record;
begin
  if tg_op = 'UPDATE' then
    raise exception '消込は変更できません。解除して登録し直してください' using errcode = '23514';
  end if;
  -- 両明細をID順にロックしてから残額を検査する
  perform 1 from accounting.journal_lines
    where id in (new.original_line_id, new.settling_line_id) order by id for update;

  select l.side, l.account_id, l.partner_id, l.amount, e.status, a.category, a.is_reconcilable
    into v_original
    from accounting.journal_lines l
    join accounting.journal_entries e on e.id = l.entry_id
    join accounting.accounts a on a.id = l.account_id
   where l.id = new.original_line_id;
  select l.side, l.account_id, l.partner_id, l.amount, e.status
    into v_settling
    from accounting.journal_lines l
    join accounting.journal_entries e on e.id = l.entry_id
   where l.id = new.settling_line_id;

  if v_original.side is null or v_settling.side is null then
    raise exception '対象の明細がありません' using errcode = 'P0002';
  end if;
  if v_original.status <> 'active' or v_settling.status <> 'active' then
    raise exception '取消した伝票の明細は消込できません' using errcode = '23514';
  end if;
  if not v_original.is_reconcilable
     or v_original.account_id <> v_settling.account_id
     or v_original.partner_id is distinct from v_settling.partner_id then
    raise exception '消込は科目と取引先が同じ債権債務の明細だけです' using errcode = '23514';
  end if;
  if v_original.side = v_settling.side
     or v_original.side <> (case v_original.category when 'asset' then 'debit' else 'credit' end) then
    raise exception '消込は貸借が反対の明細だけです' using errcode = '23514';
  end if;
  if private.line_settled(new.original_line_id) + new.amount > v_original.amount
     or private.line_settled(new.settling_line_id) + new.amount > v_settling.amount then
    raise exception '消込の合計が明細の金額を超えます' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger check_settlement before insert or update on accounting.settlements
  for each row execute function private.check_settlement();

create function private.reject_truncate() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception '全削除はできません' using errcode = '23514';
end $$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'journal_entries', 'journal_lines', 'settlements', 'month_closings'
  ] loop
    execute format(
      'create trigger audit after insert or update or delete on accounting.%I
         for each row execute function private.write_audit()', t);
    execute format(
      'create trigger no_truncate before truncate on accounting.%I
         for each statement execute function private.reject_truncate()', t);
    execute format('alter table accounting.%I enable row level security', t);
    execute format(
      'create policy books_select on accounting.%I for select to authenticated
         using ((select private.has_role(array[''accountant'', ''viewer''])))', t);
    execute format(
      'revoke all on accounting.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on accounting.%I to authenticated', t);
  end loop;
end $$;
revoke all on all sequences in schema accounting from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 通常の操作の共通処理

-- 帳簿への書き込みを直列にする(月50件程度なので全年度の行をID順にロックする)。
-- 登録、締め、消込が互いに追い越さず、デッドロックもしない。
create function private.lock_books() returns void
language plpgsql set search_path = ''
as $$
begin
  -- ロックの後の検査は、待った相手の結果が見える分離レベルが前提
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'この分離レベルでは実行できません' using errcode = '0A000';
  end if;
  perform 1 from accounting.fiscal_years order by id for update;
end $$;

-- 指定日の伝票・消込を通常の操作で書けることを確認し、年度IDを返す
create function private.require_open_date(p_date date) returns bigint
language plpgsql stable set search_path = ''
as $$
declare v_year accounting.fiscal_years;
begin
  select * into v_year from accounting.fiscal_years f
   where p_date between f.start_date and f.end_date;
  if not found then
    raise exception '発生日の年度がありません' using errcode = '23514';
  end if;
  if v_year.status = 'closed' then
    raise exception '決算確定した年度は変更できません' using errcode = '23514';
  end if;
  if p_date <= date '2027-02-28' and not private.switchover_confirmed() then
    raise exception '切替確定までは2027年2月28日以前の登録・変更はできません' using errcode = '23514';
  end if;
  if exists (select 1 from accounting.month_closings c
             where c.month = date_trunc('month', p_date)::date and c.reopened_at is null) then
    raise exception '締めた月は変更できません' using errcode = '23514';
  end if;
  return v_year.id;
end $$;

create function private.require_manual_editable(p_is_migrated boolean) returns void
language plpgsql stable set search_path = ''
as $$
begin
  if p_is_migrated and not private.switchover_confirmed() then
    raise exception '切替確定までは移行データの手修正と消込はできません' using errcode = '23514';
  end if;
end $$;

-- 変更・取消する伝票をロックして返す。明細もロックし、消込との競合を防ぐ
create function private.lock_entry(p_entry_id bigint, p_version integer)
returns accounting.journal_entries
language plpgsql set search_path = ''
as $$
declare v_entry accounting.journal_entries;
begin
  select * into v_entry from accounting.journal_entries where id = p_entry_id for update;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
  if v_entry.version is distinct from p_version then
    raise exception 'ほかの人が先に変更しました。開き直してください' using errcode = 'PT409';
  end if;
  if v_entry.status <> 'active' then
    raise exception '取消した伝票は変更できません' using errcode = '23514';
  end if;
  perform private.require_manual_editable(v_entry.is_migrated);
  perform 1 from accounting.journal_lines where entry_id = p_entry_id order by id for update;
  return v_entry;
end $$;

-- 明細を書き込み、入力順の明細IDを返す。
-- id のある明細はその行を更新し、入力にない行は削除する。
-- p_ok_accounts, p_ok_activities は使用停止でも使える科目と活動(訂正元にあるもの)
create function private.write_lines(
  p_entry_id bigint, p_lines jsonb, p_allow_settles boolean,
  p_ok_accounts bigint[] default '{}', p_ok_activities bigint[] default '{}'
) returns bigint[]
language plpgsql set search_path = ''
as $$
declare
  v_line jsonb;
  v_no integer := 0;
  v_id bigint;
  v_ids bigint[] := '{}';
  v_keep bigint[];
  v_old accounting.journal_lines;
  v_account bigint;
  v_activity bigint;
  v_settles jsonb;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0
     or exists (select 1 from jsonb_array_elements(p_lines) x where jsonb_typeof(x) <> 'object') then
    raise exception '明細がありません' using errcode = '23514';
  end if;

  -- 科目の区分や使用停止の変更と競合しないよう、使う科目と活動をロックする
  perform 1 from accounting.accounts
    where id in (select (x ->> 'account_id')::bigint from jsonb_array_elements(p_lines) x)
    order by id for share;
  perform 1 from accounting.activities
    where id in (select (x ->> 'activity_id')::bigint from jsonb_array_elements(p_lines) x)
    order by id for share;

  select coalesce(array_agg((x ->> 'id')::bigint), '{}') into v_keep
    from jsonb_array_elements(p_lines) x where x ->> 'id' is not null;
  if cardinality(v_keep) <> (select count(distinct k) from unnest(v_keep) k)
     or cardinality(v_keep) <> (select count(*) from accounting.journal_lines
                                where entry_id = p_entry_id and id = any (v_keep)) then
    raise exception '明細の指定が正しくありません' using errcode = '23514';
  end if;
  if exists (select 1 from accounting.journal_lines l
             where l.entry_id = p_entry_id and l.id <> all (v_keep)
               and private.line_settled(l.id) > 0) then
    raise exception '消込のある明細は削除できません' using errcode = '23514';
  end if;
  delete from accounting.journal_lines where entry_id = p_entry_id and id <> all (v_keep);

  for v_line in select x from jsonb_array_elements(p_lines) with ordinality t(x, n) order by n loop
    v_no := v_no + 1;
    if v_line ? 'settles' and not p_allow_settles then
      raise exception 'この操作では消込を指定できません' using errcode = '23514';
    end if;
    if jsonb_typeof(v_line -> 'amount') is distinct from 'number'
       or (v_line ->> 'amount') !~ '^[1-9][0-9]{0,14}$' then
      raise exception '金額は円の正の整数で指定してください' using errcode = '23514';
    end if;
    v_id := (v_line ->> 'id')::bigint;
    v_account := (v_line ->> 'account_id')::bigint;
    v_activity := (v_line ->> 'activity_id')::bigint;
    v_settles := coalesce(v_line -> 'settles', '[]'::jsonb);
    if jsonb_typeof(v_settles) <> 'array' then
      raise exception '消込の指定が正しくありません' using errcode = '23514';
    end if;
    -- 使用停止の科目・活動は、新しい明細と、科目・活動を変える明細では使えない
    select * into v_old from accounting.journal_lines where id = v_id;
    -- 停止科目は、行の全額が消込なら過去の債権債務を消すために使える
    if (v_id is null or v_old.account_id is distinct from v_account)
       and v_account <> all (p_ok_accounts)
       and exists (select 1 from accounting.accounts where id = v_account and is_disabled)
       and (select sum(case when jsonb_typeof(x -> 'amount') = 'number'
                            then (x ->> 'amount')::numeric end)
              from jsonb_array_elements(v_settles) x)
           is distinct from (v_line ->> 'amount')::numeric then
      raise exception '使用停止の科目は使えません' using errcode = '23514';
    end if;
    -- 停止活動は、消込の行が元の明細と同じ活動なら使える
    if (v_id is null or v_old.activity_id is distinct from v_activity)
       and exists (select 1 from accounting.activities where id = v_activity and is_disabled)
       and v_activity <> all (p_ok_activities)
       and (v_settles = '[]'::jsonb or exists (
              select 1 from jsonb_array_elements(v_settles) x
                left join accounting.journal_lines o on o.id = (x ->> 'line_id')::bigint
               where o.activity_id is distinct from v_activity)) then
      raise exception '使用停止の活動は使えません' using errcode = '23514';
    end if;
    if v_id is null then
      insert into accounting.journal_lines (
        entry_id, line_no, side, account_id, amount, tax_category,
        partner_id, activity_id, grant_id, business_category, note)
      values (
        p_entry_id, v_no, v_line ->> 'side', (v_line ->> 'account_id')::bigint,
        (v_line ->> 'amount')::bigint, v_line ->> 'tax_category',
        (v_line ->> 'partner_id')::bigint, (v_line ->> 'activity_id')::bigint,
        (v_line ->> 'grant_id')::bigint,
        coalesce(v_line ->> 'business_category', 'unassigned'),
        coalesce(v_line ->> 'note', ''))
      returning id into v_id;
    else
      update accounting.journal_lines set
        line_no = v_no, side = v_line ->> 'side', account_id = (v_line ->> 'account_id')::bigint,
        amount = (v_line ->> 'amount')::bigint, tax_category = v_line ->> 'tax_category',
        partner_id = (v_line ->> 'partner_id')::bigint,
        activity_id = (v_line ->> 'activity_id')::bigint,
        grant_id = (v_line ->> 'grant_id')::bigint,
        business_category = coalesce(v_line ->> 'business_category', 'unassigned'),
        note = coalesce(v_line ->> 'note', '')
      where id = v_id;
    end if;
    v_ids := v_ids || v_id;
  end loop;

  -- 移行データでも、手で変更するときは事業区分を必須にする
  if exists (select 1 from accounting.journal_lines l
             join accounting.accounts a on a.id = l.account_id
             where l.entry_id = p_entry_id and a.category in ('revenue', 'expense')
               and l.business_category = 'unassigned') then
    raise exception '収益・費用の行には事業区分が必要です' using errcode = '23514';
  end if;
  perform private.assert_balanced(p_entry_id);
  return v_ids;
end $$;

-- 呼ぶ前に権限の検査と lock_books を済ませる
create function private.insert_entry(
  p_key uuid, p_date date, p_source text, p_corrects bigint
) returns bigint
language plpgsql set search_path = ''
as $$
declare
  v_year bigint;
  v_id bigint;
begin
  if p_key is null then
    raise exception '一意キーがありません' using errcode = '22004';
  end if;
  if exists (select 1 from accounting.journal_entries where idempotency_key = p_key) then
    raise exception '同じ内容がすでに登録されています' using errcode = '23505';
  end if;
  v_year := private.require_open_date(p_date);
  insert into accounting.journal_entries (
    fiscal_year_id, entry_number, entry_date, source, corrects_entry_id,
    idempotency_key, created_by, updated_by)
  values (
    v_year,
    (select coalesce(max(entry_number), 0) + 1 from accounting.journal_entries
      where fiscal_year_id = v_year),
    p_date, p_source, p_corrects, p_key, auth.uid(), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- 呼ぶ前に権限の検査と lock_books を済ませる
create function private.insert_settlement(p_line_a bigint, p_line_b bigint, p_amount bigint)
returns bigint
language plpgsql set search_path = ''
as $$
declare
  v_date date;
  v_count integer;
  v_migrated boolean;
  v_a_is_original boolean;
  v_id bigint;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception '金額は円の正の整数で指定してください' using errcode = '23514';
  end if;
  perform 1 from accounting.journal_lines
    where id in (p_line_a, p_line_b) order by id for update;
  select count(*), max(e.entry_date), bool_or(e.is_migrated)
    into v_count, v_date, v_migrated
    from accounting.journal_lines l join accounting.journal_entries e on e.id = l.entry_id
   where l.id in (p_line_a, p_line_b);
  if v_count <> 2 then
    raise exception '対象の明細がありません' using errcode = 'P0002';
  end if;
  perform private.require_manual_editable(v_migrated);
  -- 締めは消込日(両明細の発生日の遅い方)で判定する
  perform private.require_open_date(v_date);

  select l.side = (case a.category when 'asset' then 'debit' else 'credit' end)
    into v_a_is_original
    from accounting.journal_lines l join accounting.accounts a on a.id = l.account_id
   where l.id = p_line_a;
  insert into accounting.settlements (original_line_id, settling_line_id, amount)
  values (
    case when v_a_is_original then p_line_a else p_line_b end,
    case when v_a_is_original then p_line_b else p_line_a end,
    p_amount)
  returning id into v_id;
  return v_id;
end $$;

-- 訂正の登録・変更・取消では、訂正元をたどってすべての版を上げる。
-- 訂正の前に開いた画面からの操作を競合にする
create function private.bump_originals(p_entry_id bigint) returns void
language plpgsql set search_path = ''
as $$
begin
  update accounting.journal_entries
     set version = version + 1, updated_by = auth.uid()
   where id in (
     with recursive originals as (
       select corrects_entry_id as id from accounting.journal_entries where id = p_entry_id
       union
       select e.corrects_entry_id from accounting.journal_entries e join originals o on e.id = o.id
     )
     select id from originals where id is not null);
end $$;

-- ---------------------------------------------------------------- 公開する関数: 伝票

create function accounting.create_entry(p_key uuid, p_date date, p_lines jsonb) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare v_id bigint;
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  v_id := private.insert_entry(p_key, p_date, 'manual', null);
  perform private.write_lines(v_id, p_lines, false);
  return v_id;
end $$;

-- 訂正仕訳: 元の伝票を参照する新しい伝票。元の伝票は締めた月のままでよい
-- p_version は元の伝票の版番号
create function accounting.correct_entry(
  p_original_id bigint, p_version integer, p_key uuid, p_date date, p_lines jsonb
) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_original accounting.journal_entries;
  v_id bigint;
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  -- 再送は版の競合より先に判定する(登録で元の版が上がるため)
  if exists (select 1 from accounting.journal_entries where idempotency_key = p_key) then
    raise exception '同じ内容がすでに登録されています' using errcode = '23505';
  end if;
  select * into v_original from accounting.journal_entries where id = p_original_id for update;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
  if v_original.version is distinct from p_version then
    raise exception 'ほかの人が先に変更しました。開き直してください' using errcode = 'PT409';
  end if;
  if v_original.status <> 'active' then
    raise exception '取消した伝票は訂正できません' using errcode = '23514';
  end if;
  perform private.require_manual_editable(v_original.is_migrated);
  -- 未区分は訂正の前に解消する(訂正があると元は変更できない)。確定済みの年度は解消できないので除く
  if exists (select 1 from accounting.fiscal_years f
             where f.id = v_original.fiscal_year_id and f.status <> 'closed')
     and exists (select 1 from accounting.journal_lines l
                 join accounting.accounts a on a.id = l.account_id
                 where l.entry_id = p_original_id and a.category in ('revenue', 'expense')
                   and l.business_category = 'unassigned') then
    raise exception '先に事業区分を付けてください' using errcode = '23514';
  end if;
  v_id := private.insert_entry(p_key, p_date, 'manual', p_original_id);
  perform private.write_lines(v_id, p_lines, false,
    array(select account_id from accounting.journal_lines where entry_id = p_original_id),
    array(select activity_id from accounting.journal_lines
          where entry_id = p_original_id and activity_id is not null));
  perform private.bump_originals(v_id);
  return v_id;
end $$;

create function accounting.update_entry(
  p_entry_id bigint, p_version integer, p_date date, p_lines jsonb
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_entry accounting.journal_entries;
  v_moved record;
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  v_entry := private.lock_entry(p_entry_id, p_version);
  -- 発生日は変更前後の両方で判定する
  perform private.require_open_date(v_entry.entry_date);
  if private.require_open_date(p_date) <> v_entry.fiscal_year_id then
    raise exception '年度をまたぐ日付変更はできません。取消して登録し直してください' using errcode = '23514';
  end if;

  -- 発生日の変更で消込日が動く場合は、消込日も変更前後の両方で判定する
  for v_moved in
    select distinct greatest(v_entry.entry_date, o.entry_date) as old_date,
                    greatest(p_date, o.entry_date) as new_date
      from accounting.journal_lines l
      join accounting.settlements s on l.id in (s.original_line_id, s.settling_line_id)
      join accounting.journal_lines ol
        on ol.id in (s.original_line_id, s.settling_line_id) and ol.id <> l.id
      join accounting.journal_entries o on o.id = ol.entry_id
     where l.entry_id = p_entry_id
  loop
    if v_moved.old_date <> v_moved.new_date then
      perform private.require_open_date(v_moved.old_date);
      perform private.require_open_date(v_moved.new_date);
    end if;
  end loop;

  update accounting.journal_entries
     set entry_date = p_date, version = version + 1, updated_by = auth.uid()
   where id = p_entry_id;
  perform private.write_lines(p_entry_id, p_lines, false);
  perform private.bump_originals(p_entry_id);
end $$;

create function accounting.cancel_entry(p_entry_id bigint, p_version integer, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_entry accounting.journal_entries;
  v_reason text := private.clean_name(p_reason);
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  if coalesce(v_reason, '') = '' then
    raise exception '取消の理由を入力してください' using errcode = '23514';
  end if;
  v_entry := private.lock_entry(p_entry_id, p_version);
  perform private.require_open_date(v_entry.entry_date);
  update accounting.journal_entries
     set status = 'cancelled', cancel_reason = v_reason,
         version = version + 1, updated_by = auth.uid()
   where id = p_entry_id;
  perform private.bump_originals(p_entry_id);
end $$;

-- ---------------------------------------------------------------- 公開する関数: 消込

-- (a) 入出金の伝票と消込を同時に登録する。
-- 明細の settles: [{"line_id": 元の明細ID, "amount": 金額}]
create function accounting.register_settlement_entry(p_key uuid, p_date date, p_lines jsonb)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_id bigint;
  v_ids bigint[];
  v_target record;
  v_count integer := 0;
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  v_id := private.insert_entry(p_key, p_date, 'settlement', null);
  v_ids := private.write_lines(v_id, p_lines, true);
  for v_target in
    select t.n, (s ->> 'line_id')::bigint as line_id, s -> 'amount' as amount
      from jsonb_array_elements(p_lines) with ordinality t(x, n),
           jsonb_array_elements(coalesce(t.x -> 'settles', '[]'::jsonb)) s
     order by line_id, t.n
  loop
    if jsonb_typeof(v_target.amount) is distinct from 'number'
       or v_target.amount::text !~ '^[1-9][0-9]{0,14}$' then
      raise exception '金額は円の正の整数で指定してください' using errcode = '23514';
    end if;
    -- 同じ伝票の中の明細は対象にしない
    if v_target.line_id = any (v_ids) then
      raise exception '消込の対象が正しくありません' using errcode = '23514';
    end if;
    perform private.insert_settlement(v_ids[v_target.n], v_target.line_id,
                                      v_target.amount::text::bigint);
    v_count := v_count + 1;
  end loop;
  if v_count = 0 then
    raise exception '消込の対象がありません' using errcode = '23514';
  end if;
  return v_id;
end $$;

-- (b) 既存の明細どうしを対応付ける(仕訳は作らない)
create function accounting.link_settlement(p_line_a bigint, p_line_b bigint, p_amount bigint)
returns bigint
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  return private.insert_settlement(p_line_a, p_line_b, p_amount);
end $$;

-- (b) 対応付けを解除する。前の値は操作履歴に残る
create function accounting.unlink_settlement(p_settlement_id bigint) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_date date;
  v_migrated boolean;
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  perform 1 from accounting.journal_lines l
    join accounting.settlements s on l.id in (s.original_line_id, s.settling_line_id)
    where s.id = p_settlement_id order by l.id for update of l;
  select max(e.entry_date), bool_or(e.is_migrated) into v_date, v_migrated
    from accounting.settlements s
    join accounting.journal_lines l on l.id in (s.original_line_id, s.settling_line_id)
    join accounting.journal_entries e on e.id = l.entry_id
   where s.id = p_settlement_id;
  if v_date is null then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
  perform private.require_manual_editable(v_migrated);
  perform private.require_open_date(v_date);
  delete from accounting.settlements where id = p_settlement_id;
end $$;

-- ---------------------------------------------------------------- 公開する関数: 締め

create function accounting.close_month(p_month date) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_year bigint;
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  select id into v_year from accounting.fiscal_years
   where v_month between start_date and end_date;
  if v_year is null then
    raise exception 'この月の年度がありません' using errcode = '23514';
  end if;
  if exists (select 1 from accounting.month_closings
             where month = v_month and reopened_at is null) then
    raise exception 'この月はすでに締めています' using errcode = '23505';
  end if;
  insert into accounting.month_closings (fiscal_year_id, month, closed_by)
  values (v_year, v_month, auth.uid());
end $$;

create function accounting.reopen_month(p_month date, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_reason text := private.clean_name(p_reason);
  v_status text;
begin
  perform private.require_role(array['accountant']);
  perform private.lock_books();
  if coalesce(v_reason, '') = '' then
    raise exception '解除の理由を入力してください' using errcode = '23514';
  end if;
  select f.status into v_status
    from accounting.month_closings c
    join accounting.fiscal_years f on f.id = c.fiscal_year_id
   where c.month = v_month and c.reopened_at is null;
  if v_status is null then
    raise exception 'この月は締めていません' using errcode = 'P0002';
  end if;
  -- 決算確定の解除の機能ができるまで(第2段階)、確定した年度の締めは解除しない
  if v_status = 'closed' then
    raise exception '決算確定した年度の締めは解除できません' using errcode = '23514';
  end if;
  update accounting.month_closings
     set reopened_at = now(), reopened_by = auth.uid(), reopen_reason = v_reason
   where month = v_month and reopened_at is null;
end $$;

-- ---------------------------------------------------------------- 公開する関数: 未収未払一覧

-- 基準日時点で残額のある債権債務の明細。
-- 消込日(両明細の発生日の遅い方)が基準日より後の消込は、まだないものとする。
create function accounting.list_open_items(p_as_of date)
returns table (
  line_id bigint, entry_id bigint, fiscal_year_id bigint, entry_number integer,
  entry_date date, account_id bigint, partner_id bigint, side text,
  amount bigint, settled_amount bigint, remaining_amount bigint
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.require_role(array['accountant', 'viewer']);
  if p_as_of is null then
    raise exception '基準日を指定してください' using errcode = '22004';
  end if;
  return query
    with settled as (
      select v.line_id, sum(s.amount) as total
        from accounting.settlements s
        join accounting.journal_lines ol on ol.id = s.original_line_id
        join accounting.journal_entries oe on oe.id = ol.entry_id
        join accounting.journal_lines sl on sl.id = s.settling_line_id
        join accounting.journal_entries se on se.id = sl.entry_id
        cross join lateral (values (s.original_line_id), (s.settling_line_id)) v(line_id)
       where greatest(oe.entry_date, se.entry_date) <= p_as_of
       group by v.line_id
    )
    select l.id, e.id, e.fiscal_year_id, e.entry_number, e.entry_date,
           l.account_id, l.partner_id, l.side, l.amount,
           coalesce(x.total, 0)::bigint, (l.amount - coalesce(x.total, 0))::bigint
      from accounting.journal_lines l
      join accounting.journal_entries e on e.id = l.entry_id
      join accounting.accounts a on a.id = l.account_id
      left join settled x on x.line_id = l.id
     where a.is_reconcilable and e.status = 'active' and e.entry_date <= p_as_of
       and l.amount > coalesce(x.total, 0)
     order by l.account_id, l.partner_id, e.entry_date, l.id;
end $$;

-- ---------------------------------------------------------------- 科目の変更

-- 仕訳で使った科目は区分・現金預金・消込対象も変更できない。
-- 科目の行ロック(for update)が、登録側の for share と競合を防ぐ。
create or replace function accounting.update_account(
  p_id bigint, p_name text, p_category text,
  p_is_cash boolean, p_is_reconcilable boolean, p_is_disabled boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_old accounting.accounts;
begin
  perform private.require_role(array['accountant']);
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'この分離レベルでは実行できません' using errcode = '0A000';
  end if;
  select * into v_old from accounting.accounts where id = p_id for update;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
  if (p_category is distinct from v_old.category
      or p_is_cash is distinct from v_old.is_cash
      or p_is_reconcilable is distinct from v_old.is_reconcilable)
     and (v_old.code is not null
          or exists (select 1 from accounting.journal_lines where account_id = p_id)) then
    raise exception 'この科目の区分・現金預金・消込対象は変更できません' using errcode = '23514';
  end if;
  if p_is_disabled is distinct from false and v_old.code in (
    'cash', 'bank_1', 'bank_2', 'accounts_receivable', 'other_receivable',
    'accounts_payable', 'net_assets_brought_forward'
  ) then
    raise exception 'この科目は使用停止できません' using errcode = '23514';
  end if;
  update accounting.accounts
     set name = private.clean_name(p_name), category = p_category, is_cash = p_is_cash,
         is_reconcilable = p_is_reconcilable, is_disabled = p_is_disabled
   where id = p_id;
end $$;

-- ---------------------------------------------------------------- 実行権限

revoke all on all functions in schema private from public, anon, service_role;

grant execute on function
  accounting.create_entry(uuid, date, jsonb),
  accounting.correct_entry(bigint, integer, uuid, date, jsonb),
  accounting.update_entry(bigint, integer, date, jsonb),
  accounting.cancel_entry(bigint, integer, text),
  accounting.register_settlement_entry(uuid, date, jsonb),
  accounting.link_settlement(bigint, bigint, bigint),
  accounting.unlink_settlement(bigint),
  accounting.close_month(date),
  accounting.reopen_month(date, text),
  accounting.list_open_items(date)
  to authenticated;
