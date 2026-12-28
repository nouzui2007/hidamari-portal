-- 会計の土台: 利用者、権限、マスタ、年度、操作履歴
-- 書き込みはDB関数のみ。テーブルへの直接の書き込み権限は与えない。

-- このロールが今後作る関数に PUBLIC の実行権限を付けない(in schema を付けると外せない)
alter default privileges revoke execute on functions from public;
-- Supabaseが public の関数に付ける既定の実行権限も外す
alter default privileges in schema public revoke execute on functions from anon, authenticated, service_role;

create schema if not exists accounting;
create schema if not exists private; -- 内部関数。APIに公開しない

-- ---------------------------------------------------------------- テーブル

create table public.profiles (
  id uuid primary key references auth.users (id),
  display_name text not null check (display_name <> '' and display_name = btrim(display_name, E' \t\r\n\u3000')),
  active boolean not null default true,
  is_admin boolean not null default false,
  must_change_password boolean not null default true
);

create table accounting.member_roles (
  user_id uuid not null references public.profiles (id),
  role text not null check (role in ('submitter', 'accountant', 'viewer')),
  primary key (user_id, role)
);

create table accounting.accounts (
  id bigint generated always as identity primary key,
  code text unique, -- 仕訳の規則が参照する初期科目だけが持つ
  name text not null unique check (name <> '' and name = btrim(name, E' \t\r\n\u3000')),
  category text not null
    check (category in ('asset', 'liability', 'net_asset', 'revenue', 'expense')),
  is_cash boolean not null default false,
  is_reconcilable boolean not null default false,
  is_disabled boolean not null default false,
  check (not is_cash or category = 'asset'),
  check (not is_reconcilable or category in ('asset', 'liability')),
  check (not (is_cash and is_reconcilable)),
  check (category <> 'net_asset' or code is not null) -- 正味財産は初期科目だけ
);

create table accounting.members (
  id bigint generated always as identity primary key,
  name text not null check (name <> '' and name = btrim(name, E' \t\r\n\u3000'))
);

create table accounting.partners (
  id bigint generated always as identity primary key,
  name text not null check (name <> '' and name = btrim(name, E' \t\r\n\u3000')),
  kind text not null check (kind in ('business', 'individual')),
  aliases text[] not null default '{}',
  member_id bigint references accounting.members (id),
  profile_id uuid references public.profiles (id),
  check (kind = 'individual' or (member_id is null and profile_id is null))
);
create unique index partners_member_id_key on accounting.partners (member_id)
  where member_id is not null;
create unique index partners_profile_id_key on accounting.partners (profile_id)
  where profile_id is not null;

create table accounting.activities (
  id bigint generated always as identity primary key,
  name text not null unique check (name <> '' and name = btrim(name, E' \t\r\n\u3000')),
  is_disabled boolean not null default false
);

create table accounting.grants (
  id bigint generated always as identity primary key,
  name text not null unique check (name <> '' and name = btrim(name, E' \t\r\n\u3000'))
);

create table accounting.fiscal_years (
  id bigint generated always as identity primary key,
  year integer not null unique check (year between 2000 and 2999),
  start_date date not null,
  end_date date not null,
  allocation_basis text,          -- 共通費の按分基準
  allocation_evidence text,       -- 算定根拠
  allocation_rate numeric(5, 2) check (allocation_rate between 0 and 100), -- 収益事業の割合(%)
  status text not null default 'open' check (status in ('open', 'closed')), -- 未確定/決算確定
  switchover_confirmed boolean not null default false,
  check (start_date = make_date(year, 3, 1)),
  check (end_date = make_date(year + 1, 3, 1) - 1)
);

create table accounting.audit_log (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_id uuid, -- 管理画面などJWTのない操作は null
  action text not null,
  table_name text not null,
  old_value jsonb,
  new_value jsonb
);

-- ---------------------------------------------------------------- 入力の整形

-- 前後の半角・全角空白、タブ、改行を除く
create function private.clean_name(p_name text) returns text
language sql immutable set search_path = ''
as $$ select btrim(p_name, E' \t\r\n\u3000') $$;

-- 別名を整形し、NULLと空文字を除く(順序は保つ)
create function private.clean_aliases(p_aliases text[]) returns text[]
language sql immutable set search_path = ''
as $$
  select coalesce(array_agg(private.clean_name(a.alias) order by a.n), '{}')
  from unnest(p_aliases) with ordinality as a(alias, n)
  where private.clean_name(a.alias) <> ''
$$;

-- ---------------------------------------------------------------- 権限判定

create function private.is_aal2() returns boolean
language sql stable set search_path = ''
as $$ select coalesce(auth.jwt() ->> 'aal', '') = 'aal2' $$;

create function private.is_active_self() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active)
$$;

-- 二要素認証が必要な利用者か(管理者・会計・閲覧)
create function private.requires_mfa(p_user_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p where p.id = p_user_id and p.is_admin
  ) or exists (
    select 1 from accounting.member_roles r
    where r.user_id = p_user_id and r.role in ('accountant', 'viewer')
  )
$$;

-- 業務を使える状態か: 利用中、仮パスワードでない。
-- 二要素認証が必要な利用者は aal2 も必須(提出者を兼ねていても同じ)。
create function private.is_usable() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.active
      and not p.must_change_password
      and (private.is_aal2() or not private.requires_mfa(p.id))
  )
$$;

create function private.has_role(p_roles text[]) returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.is_usable() and exists (
    select 1 from accounting.member_roles r
    where r.user_id = auth.uid() and r.role = any (p_roles)
  )
$$;

create function private.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.is_usable() and exists (
    select 1 from public.profiles p where p.id = auth.uid() and p.is_admin
  )
$$;

create function private.require_role(p_roles text[]) returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not private.has_role(p_roles) then
    raise exception 'この操作の権限がありません' using errcode = '42501';
  end if;
end $$;

create function private.require_admin() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'この操作の権限がありません' using errcode = '42501';
  end if;
end $$;

-- ---------------------------------------------------------------- 操作履歴

create function private.write_audit() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and to_jsonb(old) = to_jsonb(new) then
    return null;
  end if;
  insert into accounting.audit_log (actor_id, action, table_name, old_value, new_value)
  values (
    auth.uid(),
    lower(tg_op),
    tg_table_schema || '.' || tg_table_name,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  );
  return null;
end $$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'public.profiles', 'accounting.member_roles', 'accounting.accounts',
    'accounting.members', 'accounting.partners', 'accounting.activities',
    'accounting.grants', 'accounting.fiscal_years'
  ] loop
    execute format(
      'create trigger audit after insert or update or delete on %s
         for each row execute function private.write_audit()', t);
  end loop;
end $$;

create function private.reject_audit_change() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception '操作履歴は変更・削除できません' using errcode = '42501';
end $$;

create trigger immutable before update or delete or truncate on accounting.audit_log
  for each statement execute function private.reject_audit_change();

-- ---------------------------------------------------------------- 書き込み関数: マスタ(会計)

create function accounting.create_account(
  p_name text, p_category text,
  p_is_cash boolean default false, p_is_reconcilable boolean default false
) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare v_id bigint;
begin
  perform private.require_role(array['accountant']);
  insert into accounting.accounts (name, category, is_cash, is_reconcilable)
  values (private.clean_name(p_name), p_category, p_is_cash, p_is_reconcilable)
  returning id into v_id;
  return v_id;
end $$;

-- code のある科目は区分・現金預金・消込対象を変更できない。
-- 自動仕訳と帳票が参照する科目は使用停止もできない。
create function accounting.update_account(
  p_id bigint, p_name text, p_category text,
  p_is_cash boolean, p_is_reconcilable boolean, p_is_disabled boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_old accounting.accounts;
begin
  perform private.require_role(array['accountant']);
  select * into v_old from accounting.accounts where id = p_id for update;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
  if v_old.code is not null and (
    p_category is distinct from v_old.category
    or p_is_cash is distinct from v_old.is_cash
    or p_is_reconcilable is distinct from v_old.is_reconcilable
  ) then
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

create function accounting.create_partner(
  p_name text, p_kind text, p_aliases text[] default '{}',
  p_member_id bigint default null, p_profile_id uuid default null
) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare v_id bigint;
begin
  perform private.require_role(array['accountant']);
  insert into accounting.partners (name, kind, aliases, member_id, profile_id)
  values (private.clean_name(p_name), p_kind, private.clean_aliases(p_aliases), p_member_id, p_profile_id)
  returning id into v_id;
  return v_id;
end $$;

create function accounting.update_partner(
  p_id bigint, p_name text, p_kind text, p_aliases text[],
  p_member_id bigint, p_profile_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  update accounting.partners
     set name = private.clean_name(p_name), kind = p_kind, aliases = private.clean_aliases(p_aliases),
         member_id = p_member_id, profile_id = p_profile_id
   where id = p_id;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
end $$;

create function accounting.create_activity(p_name text) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare v_id bigint;
begin
  perform private.require_role(array['accountant']);
  insert into accounting.activities (name) values (private.clean_name(p_name)) returning id into v_id;
  return v_id;
end $$;

create function accounting.update_activity(p_id bigint, p_name text, p_is_disabled boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  update accounting.activities set name = private.clean_name(p_name), is_disabled = p_is_disabled where id = p_id;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
end $$;

create function accounting.create_grant(p_name text) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare v_id bigint;
begin
  perform private.require_role(array['accountant']);
  insert into accounting.grants (name) values (private.clean_name(p_name)) returning id into v_id;
  return v_id;
end $$;

create function accounting.update_grant(p_id bigint, p_name text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  update accounting.grants set name = private.clean_name(p_name) where id = p_id;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
end $$;

create function accounting.create_member(p_name text) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare v_id bigint;
begin
  perform private.require_role(array['accountant']);
  insert into accounting.members (name) values (private.clean_name(p_name)) returning id into v_id;
  return v_id;
end $$;

create function accounting.update_member(p_id bigint, p_name text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  update accounting.members set name = private.clean_name(p_name) where id = p_id;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
end $$;

create function accounting.create_fiscal_year(p_year integer) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare v_id bigint;
begin
  perform private.require_role(array['accountant']);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('accounting.fiscal_years'));
  if p_year is null
     or p_year not between 2024 and extract(year from now() at time zone 'Asia/Tokyo') + 1 then
    raise exception '年度は2024年度から翌年度までの範囲で指定してください' using errcode = '23514';
  end if;
  if exists (select 1 from accounting.fiscal_years f
             where f.year = p_year + 1 and f.status = 'closed') then
    raise exception '決算確定した年度より前の年度は作成できません' using errcode = '23514';
  end if;
  -- 最初の1件を除き、既存の年度に連続する年だけ作れる(重複は unique 制約で拒否する)
  if exists (select 1 from accounting.fiscal_years)
     and not exists (select 1 from accounting.fiscal_years f
                     where f.year between p_year - 1 and p_year + 1) then
    raise exception '年度は既存の年度に続けて作成してください' using errcode = '23514';
  end if;
  insert into accounting.fiscal_years (year, start_date, end_date)
  values (p_year, make_date(p_year, 3, 1), make_date(p_year + 1, 3, 1) - 1)
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------- 書き込み関数: 利用者(管理者)
-- 最初にロックを取ってから権限を検査する。
-- 2人の管理者が同時に互いを外して、管理者がいなくなることを防ぐ。

create function public.set_user_admin(p_user_id uuid, p_is_admin boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('accounting.user_admin'));
  perform private.require_admin();
  if p_user_id = auth.uid() then
    raise exception '自分の権限は変更できません' using errcode = '42501';
  end if;
  update public.profiles set is_admin = p_is_admin where id = p_user_id;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
end $$;

-- Auth側のログイン停止は、管理者用Edge Functionが別に行う。
create function public.set_user_active(p_user_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('accounting.user_admin'));
  perform private.require_admin();
  if p_user_id = auth.uid() then
    raise exception '自分の利用状態は変更できません' using errcode = '42501';
  end if;
  update public.profiles set active = p_active where id = p_user_id;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
end $$;

create function accounting.set_user_roles(p_user_id uuid, p_roles text[]) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('accounting.user_admin'));
  perform private.require_admin();
  if p_user_id = auth.uid() then
    raise exception '自分の権限は変更できません' using errcode = '42501';
  end if;
  if p_roles is null then
    raise exception '権限の指定がありません' using errcode = '22004';
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
  delete from accounting.member_roles
   where user_id = p_user_id and role <> all (p_roles);
  insert into accounting.member_roles (user_id, role)
  select p_user_id, r.role from (select distinct unnest(p_roles) as role) r
  on conflict do nothing;
end $$;

-- ---------------------------------------------------------------- 読み取り関数(名称だけを返す)

create function accounting.list_account_names() returns table (id bigint, name text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform private.require_role(array['submitter', 'accountant', 'viewer']);
  return query select a.id, a.name from accounting.accounts a
    where not a.is_disabled order by a.id;
end $$;

create function accounting.list_activity_names() returns table (id bigint, name text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform private.require_role(array['submitter', 'accountant', 'viewer']);
  return query select a.id, a.name from accounting.activities a
    where not a.is_disabled order by a.id;
end $$;

create function accounting.list_business_partner_names() returns table (id bigint, name text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform private.require_role(array['submitter', 'accountant', 'viewer']);
  return query select p.id, p.name from accounting.partners p
    where p.kind = 'business' order by p.id;
end $$;

create function accounting.list_user_names() returns table (id uuid, display_name text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant', 'viewer']);
  return query select p.id, p.display_name from public.profiles p order by p.display_name, p.id;
end $$;

-- 自分の状態だけを返す。aal1・仮パスワード中・停止中でも呼べる(画面の案内用)
create function public.my_status()
returns table (active boolean, must_change_password boolean, mfa_required boolean)
language sql stable security definer set search_path = ''
as $$
  select p.active, p.must_change_password, private.requires_mfa(p.id)
  from public.profiles p where p.id = auth.uid()
$$;

-- ---------------------------------------------------------------- RLS

alter table public.profiles enable row level security;
alter table accounting.member_roles enable row level security;
alter table accounting.accounts enable row level security;
alter table accounting.members enable row level security;
alter table accounting.partners enable row level security;
alter table accounting.activities enable row level security;
alter table accounting.grants enable row level security;
alter table accounting.fiscal_years enable row level security;
alter table accounting.audit_log enable row level security;

-- 自分のprofilesだけは aal1・仮パスワード中でも参照できる(activeは必須)
create policy own_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) and (select private.is_active_self()));
create policy admin_select on public.profiles for select to authenticated
  using ((select private.is_admin()));

create policy own_or_admin_select on accounting.member_roles for select to authenticated
  using (
    (user_id = (select auth.uid()) and (select private.is_usable()))
    or (select private.is_admin())
  );

do $$
declare
  t text;
begin
  foreach t in array array[
    'accounts', 'members', 'partners', 'activities', 'grants', 'fiscal_years'
  ] loop
    execute format(
      'create policy books_select on accounting.%I for select to authenticated
         using ((select private.has_role(array[''accountant'', ''viewer''])))', t);
  end loop;
end $$;

-- 会計の履歴(権限を除く)は会計・閲覧。それ以外はすべて管理者だけ
create policy split_select on accounting.audit_log for select to authenticated
  using (
    case when table_name like 'accounting.%' and table_name <> 'accounting.member_roles'
      then (select private.has_role(array['accountant', 'viewer']))
      else (select private.is_admin())
    end
  );

-- ---------------------------------------------------------------- 実行・参照権限

-- Supabaseは public のテーブルに既定で全権限を付けるので外す
revoke all on public.profiles from public, anon, authenticated, service_role;
grant select on public.profiles to authenticated, service_role;

revoke all on all tables in schema accounting from public, anon, authenticated, service_role;
revoke all on all sequences in schema accounting from public, anon, authenticated, service_role;
revoke all on all functions in schema accounting from public, anon, authenticated, service_role;
revoke all on all functions in schema private from public, anon, authenticated, service_role;
-- public の関数には Supabase の既定権限が付くので外す
revoke all on function
  public.my_status(), public.set_user_admin(uuid, boolean), public.set_user_active(uuid, boolean)
  from public, anon, authenticated, service_role;

grant usage on schema accounting to authenticated;
grant select on all tables in schema accounting to authenticated;

-- 公開する関数は1つずつ許可する
grant execute on function
  public.my_status(),
  public.set_user_admin(uuid, boolean),
  public.set_user_active(uuid, boolean),
  accounting.set_user_roles(uuid, text[]),
  accounting.create_account(text, text, boolean, boolean),
  accounting.update_account(bigint, text, text, boolean, boolean, boolean),
  accounting.create_partner(text, text, text[], bigint, uuid),
  accounting.update_partner(bigint, text, text, text[], bigint, uuid),
  accounting.create_activity(text),
  accounting.update_activity(bigint, text, boolean),
  accounting.create_grant(text),
  accounting.update_grant(bigint, text),
  accounting.create_member(text),
  accounting.update_member(bigint, text),
  accounting.create_fiscal_year(integer),
  accounting.list_account_names(),
  accounting.list_activity_names(),
  accounting.list_business_partner_names(),
  accounting.list_user_names()
  to authenticated;

-- RLSのポリシーから呼ぶ判定だけを許可する(private はAPIに公開しない)
grant usage on schema private to authenticated;
grant execute on function
  private.is_active_self(), private.is_usable(),
  private.has_role(text[]), private.is_admin()
  to authenticated;
