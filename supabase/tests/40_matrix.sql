-- 全テーブル×全権限状態の参照件数と、利用者管理関数の拒否。
-- 専用の利用者 probe の状態を切り替えて確認する(ほかのテストの後に実行する)。
insert into tests.users values ('probe', '00000000-0000-0000-0000-000000000099');
insert into auth.users values (tests.uid('probe'));
insert into public.profiles (id, display_name) values (tests.uid('probe'), 'テストprobe');

-- accounting 以外の履歴は管理者だけに見えることを確認するための架空の行
insert into accounting.audit_log (action, table_name) values ('insert', 'other.sample');

create table tests.states (
  seq serial, roles text[], is_admin boolean, cond text,
  -- 期待値: all=全件, own=自分の行だけ, 0=見えない
  profiles text, member_roles text, books text, audit_user text, audit_other text
);
insert into tests.states
  (roles, is_admin, cond, profiles, member_roles, books, audit_user, audit_other) values
  ('{}',          false, 'aal2',     'own', 'own', '0',   '0',   '0'),
  ('{}',          false, 'aal1',     'own', 'own', '0',   '0',   '0'),
  ('{}',          false, 'inactive', '0',   '0',   '0',   '0',   '0'),
  ('{}',          false, 'temp_pw',  'own', '0',   '0',   '0',   '0'),
  ('{submitter}', false, 'aal2',     'own', 'own', '0',   '0',   '0'),
  ('{submitter}', false, 'aal1',     'own', 'own', '0',   '0',   '0'),
  ('{submitter}', false, 'inactive', '0',   '0',   '0',   '0',   '0'),
  ('{submitter}', false, 'temp_pw',  'own', '0',   '0',   '0',   '0'),
  ('{accountant}',false, 'aal2',     'own', 'own', 'all', '0',   'all'),
  ('{accountant}',false, 'aal1',     'own', '0',   '0',   '0',   '0'),
  ('{accountant}',false, 'inactive', '0',   '0',   '0',   '0',   '0'),
  ('{accountant}',false, 'temp_pw',  'own', '0',   '0',   '0',   '0'),
  ('{viewer}',    false, 'aal2',     'own', 'own', 'all', '0',   'all'),
  ('{viewer}',    false, 'aal1',     'own', '0',   '0',   '0',   '0'),
  ('{viewer}',    false, 'inactive', '0',   '0',   '0',   '0',   '0'),
  ('{viewer}',    false, 'temp_pw',  'own', '0',   '0',   '0',   '0'),
  ('{}',          true,  'aal2',     'all', 'all', '0',   'all', '0'),
  ('{}',          true,  'aal1',     'own', '0',   '0',   '0',   '0'),
  ('{}',          true,  'inactive', '0',   '0',   '0',   '0',   '0'),
  ('{}',          true,  'temp_pw',  'own', '0',   '0',   '0',   '0'),
  ('{accountant}',true,  'aal2',     'all', 'all', 'all', 'all', 'all'),
  ('{accountant}',true,  'aal1',     'own', '0',   '0',   '0',   '0'),
  ('{accountant}',true,  'inactive', '0',   '0',   '0',   '0',   '0'),
  ('{accountant}',true,  'temp_pw',  'own', '0',   '0',   '0',   '0');

create function tests.check_matrix() returns void language plpgsql as $$
declare
  s tests.states;
  r record;
  label text;
  total bigint;
  own bigint;
  expected bigint;
  call text;
begin
  for s in select * from tests.states order by seq loop
    update public.profiles set is_admin = s.is_admin, active = s.cond <> 'inactive',
      must_change_password = s.cond = 'temp_pw' where id = tests.uid('probe');
    delete from accounting.member_roles where user_id = tests.uid('probe');
    insert into accounting.member_roles select tests.uid('probe'), unnest(s.roles);
    label := format('%s admin=%s %s', s.roles, s.is_admin, s.cond);
    perform tests.login('probe', case when s.cond = 'aal1' then 'aal1' else 'aal2' end);

    for r in
      select * from (values
        ('public.profiles', 'true', s.profiles),
        ('accounting.member_roles', 'true', s.member_roles),
        ('accounting.accounts', 'true', s.books),
        ('accounting.members', 'true', s.books),
        ('accounting.partners', 'true', s.books),
        ('accounting.activities', 'true', s.books),
        ('accounting.grants', 'true', s.books),
        ('accounting.fiscal_years', 'true', s.books),
        ('accounting.audit_log', $q$(table_name not like 'accounting.%' or table_name = 'accounting.member_roles')$q$, s.audit_user),
        ('accounting.audit_log', $q$(table_name like 'accounting.%' and table_name <> 'accounting.member_roles')$q$, s.audit_other)
      ) v(tbl, cond, expect)
    loop
      execute format('select count(*) from %s where %s', r.tbl, r.cond) into total;
      if total = 0 then
        perform tests.record(label || ': ' || r.tbl || ' にテストデータがない', false);
      end if;
      own := case when r.tbl = 'public.profiles' then 1 else cardinality(s.roles) end;
      expected := case r.expect when 'all' then total when 'own' then own else 0 end;
      set local role authenticated;
      perform tests.eq(label || ': ' || r.tbl || ' ' || r.cond,
        format('select count(*) from %s where %s', r.tbl, r.cond), expected);
      reset role;
    end loop;

    set local role authenticated;
    perform tests.eq(label || ': my_status', format(
      'select count(*) from public.my_status() where active = %L and must_change_password = %L and mfa_required = %L',
      s.cond <> 'inactive', s.cond = 'temp_pw',
      s.is_admin or s.roles && array['accountant','viewer']), 1);

    -- 使える状態の管理者以外は、利用者管理関数をすべて拒否
    if not (s.is_admin and s.cond = 'aal2') then
      foreach call in array array[
        $q$public.set_user_admin(tests.uid('submitter'), true)$q$,
        $q$public.set_user_active(tests.uid('submitter'), false)$q$,
        $q$accounting.set_user_roles(tests.uid('submitter'), '{accountant}')$q$]
      loop
        perform tests.throws(label || ': ' || call || ' 不可', 'select ' || call);
      end loop;
    end if;
    reset role;
  end loop;
end $$;
select tests.check_matrix();

-- anon と service_role
set role anon;
select tests.throws('anon: ' || t || ' 参照不可', 'select * from ' || t) from unnest(array[
  'public.profiles','accounting.member_roles','accounting.accounts','accounting.members',
  'accounting.partners','accounting.activities','accounting.grants','accounting.fiscal_years',
  'accounting.audit_log']) t;
select tests.throws('anon: ' || c || ' 不可', 'select ' || c) from unnest(array[
  'public.my_status()', 'public.set_user_admin(gen_random_uuid(), true)',
  'public.set_user_active(gen_random_uuid(), true)',
  $$accounting.set_user_roles(gen_random_uuid(), '{}')$$]) c;
reset role;
set role service_role;
select tests.throws('service_role: ' || c || ' 不可', 'select ' || c) from unnest(array[
  'public.my_status()', 'public.set_user_admin(gen_random_uuid(), true)',
  'public.set_user_active(gen_random_uuid(), true)']) c;
reset role;

-- probe を後続の確認に影響しない状態に戻す
update public.profiles set is_admin = false, active = true, must_change_password = false
  where id = tests.uid('probe');
delete from accounting.member_roles where user_id = tests.uid('probe');
