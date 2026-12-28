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

-- 初期科目
select tests.eq('科目は46件', 'select count(*) from accounting.accounts', 46);
select tests.eq('資産9', $$select count(*) from accounting.accounts where category='asset'$$, 9);
select tests.eq('負債6', $$select count(*) from accounting.accounts where category='liability'$$, 6);
select tests.eq('正味財産1', $$select count(*) from accounting.accounts where category='net_asset'$$, 1);
select tests.eq('収益6', $$select count(*) from accounting.accounts where category='revenue'$$, 6);
select tests.eq('費用24', $$select count(*) from accounting.accounts where category='expense'$$, 24);
select tests.eq('現金預金3', 'select count(*) from accounting.accounts where is_cash', 3);
select tests.eq('消込対象10', 'select count(*) from accounting.accounts where is_reconcilable', 10);
