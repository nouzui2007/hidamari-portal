-- 会計の土台: 利用者、権限、マスタ、年度、操作履歴
-- 書き込みはDB関数のみ。テーブルへの直接の書き込み権限は与えない。

create schema if not exists accounting;
create schema if not exists private; -- 内部関数。APIに公開しない

-- ---------------------------------------------------------------- テーブル

create table public.profiles (
  id uuid primary key references auth.users (id),
  display_name text not null check (btrim(display_name) <> ''),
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
  name text not null unique check (btrim(name) <> ''),
  category text not null
    check (category in ('asset', 'liability', 'net_asset', 'revenue', 'expense')),
  is_cash boolean not null default false,
  is_reconcilable boolean not null default false,
  is_disabled boolean not null default false,
  check (not is_cash or category = 'asset'),
  check (not is_reconcilable or category in ('asset', 'liability'))
);

create table accounting.members (
  id bigint generated always as identity primary key,
  name text not null check (btrim(name) <> '')
);

create table accounting.partners (
  id bigint generated always as identity primary key,
  name text not null check (btrim(name) <> ''),
  kind text not null check (kind in ('business', 'individual')),
  aliases text[] not null default '{}',
  member_id bigint references accounting.members (id),
  profile_id uuid references public.profiles (id)
);

create table accounting.activities (
  id bigint generated always as identity primary key,
  name text not null check (btrim(name) <> ''),
  is_disabled boolean not null default false
);

create table accounting.grants (
  id bigint generated always as identity primary key,
  name text not null check (btrim(name) <> '')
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

-- ---------------------------------------------------------------- 権限判定

create function private.is_aal2() returns boolean
language sql stable set search_path = ''
as $$ select coalesce(auth.jwt() ->> 'aal', '') = 'aal2' $$;

create function private.is_active_self() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active)
$$;

-- 業務を使える状態か: 利用中、仮パスワードでない。
-- 管理者・会計・閲覧を持つ利用者は aal2 も必須(提出者を兼ねていても同じ)。
create function private.is_usable() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.active
      and not p.must_change_password
      and (
        private.is_aal2()
        or not (
          p.is_admin
          or exists (
            select 1 from accounting.member_roles r
            where r.user_id = p.id and r.role in ('accountant', 'viewer')
          )
        )
      )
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
  values (p_name, p_category, p_is_cash, p_is_reconcilable)
  returning id into v_id;
  return v_id;
end $$;

create function accounting.update_account(
  p_id bigint, p_name text, p_category text,
  p_is_cash boolean, p_is_reconcilable boolean, p_is_disabled boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  update accounting.accounts
     set name = p_name, category = p_category, is_cash = p_is_cash,
         is_reconcilable = p_is_reconcilable, is_disabled = p_is_disabled
   where id = p_id;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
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
  values (p_name, p_kind, p_aliases, p_member_id, p_profile_id)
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
     set name = p_name, kind = p_kind, aliases = p_aliases,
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
  insert into accounting.activities (name) values (p_name) returning id into v_id;
  return v_id;
end $$;

create function accounting.update_activity(p_id bigint, p_name text, p_is_disabled boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  update accounting.activities set name = p_name, is_disabled = p_is_disabled where id = p_id;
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
  insert into accounting.grants (name) values (p_name) returning id into v_id;
  return v_id;
end $$;

create function accounting.update_grant(p_id bigint, p_name text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  update accounting.grants set name = p_name where id = p_id;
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
  insert into accounting.members (name) values (p_name) returning id into v_id;
  return v_id;
end $$;

create function accounting.update_member(p_id bigint, p_name text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.require_role(array['accountant']);
  update accounting.members set name = p_name where id = p_id;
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
  insert into accounting.fiscal_years (year, start_date, end_date)
  values (p_year, make_date(p_year, 3, 1), make_date(p_year + 1, 3, 1) - 1)
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------- 書き込み関数: 利用者(管理者)
-- 最初にロックを取ってから権限を検査する。
-- 2人の管理者が同時に互いを外して、管理者がいなくなることを防ぐ。

create function accounting.set_user_permissions(
  p_user_id uuid, p_roles text[], p_is_admin boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('accounting.user_admin'));
  perform private.require_admin();
  if p_user_id = auth.uid() then
    raise exception '自分の権限は変更できません' using errcode = '42501';
  end if;
  if p_roles is null or p_is_admin is null then
    raise exception '権限の指定がありません' using errcode = '22004';
  end if;
  update public.profiles set is_admin = p_is_admin where id = p_user_id;
  if not found then
    raise exception '対象がありません' using errcode = 'P0002';
  end if;
  delete from accounting.member_roles
   where user_id = p_user_id and role <> all (p_roles);
  insert into accounting.member_roles (user_id, role)
  select p_user_id, r.role from (select distinct unnest(p_roles) as role) r
  on conflict do nothing;
end $$;

-- Auth側のログイン停止は、管理者用Edge Functionが別に行う。
create function accounting.set_user_active(p_user_id uuid, p_active boolean) returns void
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
    'accounts', 'members', 'partners', 'activities', 'grants', 'fiscal_years', 'audit_log'
  ] loop
    execute format(
      'create policy books_select on accounting.%I for select to authenticated
         using ((select private.has_role(array[''accountant'', ''viewer''])))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- 実行・参照権限

-- Supabaseは public のテーブルに既定で全権限を付けるので外す
revoke all on public.profiles from public, anon, authenticated, service_role;
grant select on public.profiles to authenticated, service_role;

revoke all on all tables in schema accounting from public, anon, authenticated, service_role;
revoke all on all sequences in schema accounting from public, anon, authenticated, service_role;
revoke all on all functions in schema accounting from public, anon, authenticated, service_role;
revoke all on all functions in schema private from public, anon, authenticated, service_role;

grant usage on schema accounting to authenticated;
grant select on all tables in schema accounting to authenticated;
grant execute on all functions in schema accounting to authenticated;

-- RLSのポリシーから呼ぶ判定だけを許可する(private はAPIに公開しない)
grant usage on schema private to authenticated;
grant execute on function
  private.is_aal2(), private.is_active_self(), private.is_usable(),
  private.has_role(text[]), private.is_admin()
  to authenticated;
