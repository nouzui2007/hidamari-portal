-- 構造と権限の静的な確認
select tests.eq('全テーブルでRLSが有効', $$
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public','accounting') and c.relkind in ('r','p') and not c.relrowsecurity $$, 0);
select tests.eq('anon/authenticatedに直接の書き込み権限がない', $$
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace,
    unnest(array['anon','authenticated']) r(role),
    unnest(array['INSERT','UPDATE','DELETE','TRUNCATE']) p(priv)
  where n.nspname in ('public','accounting') and c.relkind in ('r','p','v')
    and has_table_privilege(r.role, c.oid, p.priv) $$, 0);
select tests.eq('anonは関数を実行できない', $$
  select count(*) from pg_proc f join pg_namespace n on n.oid = f.pronamespace
  where n.nspname in ('public','accounting','private')
    and has_function_privilege('anon', f.oid, 'EXECUTE') $$, 0);
select tests.eq('全関数がsearch_pathを固定', $$
  select count(*) from pg_proc f join pg_namespace n on n.oid = f.pronamespace
  where n.nspname in ('public','accounting','private')
    and not coalesce(f.proconfig::text like '%search_path=%', false) $$, 0);
select tests.eq('ビューはsecurity_invoker', $$
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public','accounting') and c.relkind = 'v'
    and not coalesce(c.reloptions::text like '%security_invoker=true%', false) $$, 0);

select tests.eq('audit_log以外の全テーブルに監査トリガー(行の追加・変更・削除の後)', $$
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public','accounting') and c.relkind in ('r','p')
    and c.oid <> 'accounting.audit_log'::regclass
    and not exists (select 1 from pg_trigger t
      where t.tgrelid = c.oid and t.tgname = 'audit' and t.tgenabled = 'O' and t.tgtype = 29
        and t.tgfoid = 'private.write_audit()'::regprocedure) $$, 0);

-- authenticated が実行できる関数は許可一覧と一致する(過不足なし)
create temp table allowed (f regprocedure);
insert into allowed values
  ('public.my_status()'), ('public.set_user_admin(uuid,boolean)'), ('public.set_user_active(uuid,boolean)'),
  ('accounting.set_user_roles(uuid,text[])'),
  ('accounting.create_account(text,text,boolean,boolean)'),
  ('accounting.update_account(bigint,text,text,boolean,boolean,boolean)'),
  ('accounting.create_partner(text,text,text[],bigint,uuid)'),
  ('accounting.update_partner(bigint,text,text,text[],bigint,uuid)'),
  ('accounting.create_activity(text)'), ('accounting.update_activity(bigint,text,boolean)'),
  ('accounting.create_grant(text)'), ('accounting.update_grant(bigint,text)'),
  ('accounting.create_member(text)'), ('accounting.update_member(bigint,text)'),
  ('accounting.create_fiscal_year(integer)'),
  ('accounting.list_account_names()'), ('accounting.list_activity_names()'),
  ('accounting.list_business_partner_names()'), ('accounting.list_user_names()'),
  ('accounting.create_entry(uuid,date,jsonb)'), ('accounting.correct_entry(bigint,integer,integer,uuid,date,jsonb)'),
  ('accounting.update_entry(bigint,integer,date,jsonb)'), ('accounting.cancel_entry(bigint,integer,text)'),
  ('accounting.register_settlement_entry(uuid,date,jsonb)'),
  ('accounting.link_settlement(bigint,bigint,bigint)'), ('accounting.unlink_settlement(bigint)'),
  ('accounting.close_month(date)'), ('accounting.reopen_month(date,text)'), ('accounting.list_open_items(date)'),
  ('private.is_active_self()'), ('private.is_usable()'), ('private.has_role(text[])'), ('private.is_admin()');
create temp view actual as
  select f.oid::regprocedure as f from pg_proc f join pg_namespace n on n.oid = f.pronamespace
  where n.nspname in ('public','accounting','private')
    and has_function_privilege('authenticated', f.oid, 'EXECUTE');
select tests.eq('許可一覧にない関数は実行できない', 'select count(*) from (select f from actual except select f from allowed) x', 0);
select tests.eq('許可一覧の関数は実行できる', 'select count(*) from (select f from allowed except select f from actual) x', 0);
select tests.eq('service_roleは関数を実行できない', $$
  select count(*) from pg_proc f join pg_namespace n on n.oid = f.pronamespace
  where n.nspname in ('public','accounting','private')
    and has_function_privilege('service_role', f.oid, 'EXECUTE') $$, 0);

-- 後から作る関数には PUBLIC の実行権限が付かない
set role migrator;
create function accounting.zz_probe() returns int language sql set search_path = '' as 'select 1';
reset role;
select tests.eq('新しい関数は既定で実行不可', $$select
  (has_function_privilege('anon','accounting.zz_probe()','EXECUTE')
   or has_function_privilege('authenticated','accounting.zz_probe()','EXECUTE'))::int $$, 0);
drop function accounting.zz_probe();

set role migrator;
create function public.zz_probe() returns int language sql set search_path = '' as 'select 1';
reset role;
select tests.eq('publicの新しい関数も既定で実行不可', $$
  select count(*) from unnest(array['anon','authenticated','service_role']) r
  where has_function_privilege(r, 'public.zz_probe()', 'EXECUTE') $$, 0);
drop function public.zz_probe();

-- 初期科目
select tests.eq('科目は46件', 'select count(*) from accounting.accounts', 46);
select tests.eq('資産9', $$select count(*) from accounting.accounts where category='asset'$$, 9);
select tests.eq('負債6', $$select count(*) from accounting.accounts where category='liability'$$, 6);
select tests.eq('正味財産1', $$select count(*) from accounting.accounts where category='net_asset'$$, 1);
select tests.eq('収益6', $$select count(*) from accounting.accounts where category='revenue'$$, 6);
select tests.eq('費用24', $$select count(*) from accounting.accounts where category='expense'$$, 24);
select tests.eq('現金預金3', 'select count(*) from accounting.accounts where is_cash', 3);
select tests.eq('消込対象10', 'select count(*) from accounting.accounts where is_reconcilable', 10);
